import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { ProcessSupervisor, type HarnessHost } from "@repo/harness-core/server";
import {
  createOpenCodeServerPassword,
  openCodeServerEnvironment,
  OpenCodeServerOwner,
  OpenCodeSession,
  type OpenCodeClient,
} from "@repo/harness-opencode/server";
import { z } from "zod";

const permissions = [{ action: "*", resource: "*", effect: "deny" }] as const;
const stop = { graceMs: 100, killWaitMs: 1_000 };

async function reviewHost(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<HarnessHost> {
  const info = await lstat(cwd);
  if (!isAbsolute(cwd) || !info.isDirectory() || (info.mode & 0o077) || (await readdir(cwd)).length)
    throw new Error("Expected a fresh private review directory");
  const root = await realpath(cwd);
  const home = join(root, "home");
  const workspaceRoot = join(root, "work");
  const journalDirectory = join(root, "journal");
  const isolated = {
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
  };
  for (const path of [home, workspaceRoot, journalDirectory, ...Object.values(isolated)]) {
    signal.throwIfAborted();
    await mkdir(path, { mode: 0o700 });
  }
  const environment = {
    HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", LANG: env.LANG ?? "C",
    ...openCodeServerEnvironment(isolated, createOpenCodeServerPassword()),
  };
  const supervisor = new ProcessSupervisor(2);
  const processGeneration = randomUUID();
  let fenced = false;
  return {
    workspaceRoot, instanceDirectory: home, journalDirectory, processGeneration, environment,
    get mutationsFenced() { return fenced || signal.aborted; },
    fence() { fenced = true; },
    async launch({ executable, args, omitEnvironment = [] }) {
      if (fenced || signal.aborted) throw new Error("Review stopped");
      return supervisor.launch({
        executable, args, processGeneration, cwd: workspaceRoot,
        env: Object.fromEntries(Object.entries(environment).filter(([key]) => !omitEnvironment.includes(key))),
      });
    },
    terminateProcesses: options => supervisor.terminateAll(options),
  };
}

// The full turn driver owns OpenCodePublicFree internally. This one-shot session
// has no turn lease, so check the same pinned native catalog before dispatch.
const nativePackage = z.literal("@opencode/ai/providers/openai-compatible");
const settings = z.object({
  apiKey: z.literal("public"),
  baseURL: z.literal("https://opencode.ai/inference/openai/v1"),
}).strict();
const binding = z.object({
  package: nativePackage, canonical: z.undefined(), headers: z.undefined(), body: z.undefined(),
});
const zero = z.literal(0);
const rate = z.object({
  tier: z.object({ type: z.literal("context"), size: z.number().int() }).strict().optional(),
  input: zero, output: zero, cache: z.object({ read: zero, write: zero }).strict(),
}).strict();

async function verifyCatalog(client: OpenCodeClient, directory: string, id: string, signal: AbortSignal) {
  const location = { directory };
  const options = (timeout: AbortSignal) => ({ signal: AbortSignal.any([signal, timeout]) });
  const integrations = await client.inspect("integrations", (api, timeout) =>
    api.integration.list({ location }, options(timeout)));
  if (integrations.location.directory !== directory ||
      integrations.data.filter(item => item.id === "opencode").length !== 1 ||
      integrations.data.some(item => !Array.isArray(item.connections) || item.connections.length))
    throw new Error("Anonymous Zen unavailable");
  const [providers, models] = await Promise.all([
    client.inspect("providers", (api, timeout) => api.provider.list({ location }, options(timeout))),
    client.inspect("models", (api, timeout) => api.model.list({ location, types: ["chat"] }, options(timeout))),
  ]);
  if (providers.location.directory !== directory || models.location.directory !== directory)
    throw new Error("Unexpected catalog location");
  binding.extend({
    integrationID: z.literal("opencode"), activation: z.literal("enabled"), settings,
  }).array().length(1).parse(providers.data.filter(item => item.id === "opencode"));
  binding.extend({
    modelID: z.literal(id), type: z.literal("chat"), status: z.literal("active"), enabled: z.literal(true),
    settings: settings.extend({ provider: z.literal("opencode") }),
    variants: z.array(z.object({ id: z.string() })).refine(items => items.every(item => item.id !== "default")),
    cost: rate.array().refine(rates => rates.some(item => item.tier === undefined)),
  }).array().length(1).parse(models.data.filter(item => item.providerID === "opencode" && item.id === id));
}

async function review(owner: OpenCodeServerOwner, directory: string, id: string, prompt: string, signal: AbortSignal) {
  const client = owner.transport;
  const model = { providerID: "opencode", id, variant: "default" };
  const authorize = () => signal.throwIfAborted();
  let revision = 0;
  let verified = false;
  const verify = async () => {
    const before = revision;
    await verifyCatalog(client, directory, id, signal);
    // First listing activates built-in integrations and may publish catalog updates.
    if (revision !== before) {
      const activated = revision;
      await verifyCatalog(client, directory, id, signal);
      if (revision !== activated) client.invalidate("unstable catalog");
    }
    authorize();
    verified = true;
    return authorize;
  };

  let phase: "waiting" | "running" | "writing" | "finished" | "complete" = "waiting";
  let message: string | undefined;
  let text = "";
  let lastOrdinal = -1;
  let complete!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  const session = await OpenCodeSession.create(client, { location: { directory }, model, permissions },
    async event => {
      switch (event.type) {
        case "session.execution.started":
          if (phase !== "waiting") client.invalidate("unexpected execution");
          phase = "running";
          break;
        case "session.step.started":
          if (phase !== "running" || !isDeepStrictEqual(event.data.model, model)) client.invalidate("review model");
          message = event.data.assistantMessageID;
          phase = "writing";
          break;
        case "session.text.ended":
          if (phase !== "writing" || event.data.assistantMessageID !== message ||
              !Number.isSafeInteger(event.data.ordinal) || event.data.ordinal <= lastOrdinal ||
              text.length + event.data.text.length > 1_048_576) client.invalidate("review text");
          lastOrdinal = event.data.ordinal;
          text += event.data.text;
          break;
        case "session.step.ended":
          if (phase !== "writing" || event.data.assistantMessageID !== message ||
              event.data.finish !== "stop" || event.data.cost !== 0 || !text.trim()) client.invalidate("review step");
          phase = "finished";
          break;
        case "session.execution.succeeded":
          if (phase !== "finished") client.invalidate("incomplete review");
          phase = "complete";
          complete();
          break;
        case "session.execution.failed":
        case "session.execution.interrupted":
          client.invalidate("review execution");
      }
    }, {
      beforeCreate: verify,
      observe(event) {
        if (["integration.updated", "provider.updated", "model.updated", "agent.updated", "plugin.updated"].includes(event.type)) {
          if (verified) client.invalidate("catalog changed");
          revision++;
        }
        if (event.type.startsWith("session.tool.") || event.type.startsWith("credential.") ||
            event.type === "config.updated" || event.type === "permission.asked" || event.type === "form.created" ||
            event.type === "session.agent.selected" || event.type === "session.model.selected" ||
            event.type === "session.permissions" || event.type === "session.moved" ||
            (event.type === "session.created" && event.data.parentID !== undefined) ||
            (event.type === "session.usage.updated" && event.data.cost !== 0))
          client.invalidate("review profile changed");
      },
    });
  await session.assertPermissions(permissions);
  await verify();
  await session.prompt(prompt, authorize);
  await Promise.race([done, client.disconnected.then(() => { throw new Error("Review disconnected"); })]);
  await session.assertPermissions(permissions);
  if ((await session.usage()).cost !== 0) client.invalidate("review cost");
  while (client.continuity === "ready") {
    authorize();
    const barrier = client.observationBarrierRevision();
    if (barrier !== undefined && await session.drained() && client.sealObservationStream(barrier)) {
      session.fence();
      if (await owner.shutdownAfterSeal()) return text.trim();
      break;
    }
    await delay(50, undefined, { signal });
  }
  throw new Error("Review stream incomplete");
}

export async function runOpenCodeReview(
  executable: string, cwd: string, env: NodeJS.ProcessEnv, modelId: string, prompt: string, signal: AbortSignal,
): Promise<string> {
  const deadline = AbortSignal.timeout(120_000);
  const active = AbortSignal.any([signal, deadline]);
  try {
    active.throwIfAborted();
    const id = /^opencode\/([a-z0-9][a-z0-9._-]*-free)$/u.exec(modelId)?.[1];
    if (!id || !prompt.trim() || prompt.length > 1_048_576) throw new Error("Invalid review input");
    const host = await reviewHost(cwd, env, active);
    let owner: OpenCodeServerOwner | undefined;
    const cancel = () => {
      host.fence();
      void host.terminateProcesses(stop);
    };
    active.addEventListener("abort", cancel, { once: true });
    try {
      owner = await OpenCodeServerOwner.start({ host, executable, signal: active });
      const result = await review(owner, host.workspaceRoot, id, prompt, active);
      active.throwIfAborted();
      return result;
    } finally {
      active.removeEventListener("abort", cancel);
      host.fence();
      const [groups] = await Promise.all([host.terminateProcesses(stop), owner?.transport.close()]);
      if (groups.some(group => group.kind !== "process_group_quiesced")) throw new Error("Review cleanup failed");
    }
  } catch {
    if (signal.aborted) throw new DOMException("OpenCode review cancelled", "AbortError");
    if (deadline.aborted) throw new Error("OpenCode review timed out");
    throw new Error("Free OpenCode review unavailable or incomplete");
  }
}
