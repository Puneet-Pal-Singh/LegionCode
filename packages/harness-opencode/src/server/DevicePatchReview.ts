import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { PatchReviewError, ProcessSupervisor, type HarnessHost } from "@repo/harness-core/server";
import { createOpenCodeServerPassword, openCodeServerEnvironment } from "./OpenCodeAuthentication.js";
import { OpenCodeServerOwner } from "./OpenCodeServerOwner.js";
import { openCodeFailure } from "./OpenCodeErrorMapper.js";
import { OpenCodeSession } from "./OpenCodeSession.js";
import { OpenCodePublicFree } from "./OpenCodePublicFree.js";
import { ModelIdSchema } from "@repo/platform-protocol";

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
    HOME: home, TMPDIR: home, PATH: "/var/empty", LANG: env.LANG ?? "C",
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

async function review(owner: OpenCodeServerOwner, directory: string, id: string, prompt: string, signal: AbortSignal,
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
) {
  const client = owner.transport;
  const model = { providerID: "opencode", id, variant: "default" };
  const authorize = () => signal.throwIfAborted();
  const catalog = new OpenCodePublicFree({
    connectionId: "opencode-public-free", billingSource: "external", authOwnerGeneration: 1,
    modelId: ModelIdSchema.parse(id),
  }, directory, model, undefined, permissions);
  const verify = async () => {
    try {
      await catalog.verify(client, signal);
    } catch {
      signal.throwIfAborted();
      throw new PatchReviewError("free_catalog");
    }
    authorize();
    return authorize;
  };

  let phase: "waiting" | "running" | "writing" | "finished" | "complete" = "waiting";
  let message: string | undefined;
  let text = "";
  let limited = false;
  let lastOrdinal = -1;
  // The SSE event may arrive before the inbox receipt. Require both, without
  // holding the observation stream open while the HTTP request settles.
  let acknowledge!: () => void;
  const running = new Promise<void>(resolve => { acknowledge = resolve; });
  let complete!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  const session = await OpenCodeSession.create(client, { location: { directory }, model, permissions },
    async event => {
      switch (event.type) {
        case "session.execution.started":
          if (phase !== "waiting") client.invalidate("unexpected execution");
          phase = "running";
          acknowledge();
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
          limited = openCodeFailure(event.data.error).code === "rate_limited";
          return client.invalidate("review execution");
        case "session.execution.interrupted":
          client.invalidate("review execution");
      }
    }, {
      beforeCreate: verify,
      observe(event) {
        catalog.observe(event);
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
  const disconnected = client.disconnected.then(() => {
    if (limited) throw new PatchReviewError("rate_limited");
    throw new Error("Review disconnected");
  });
  await Promise.race([running, disconnected]);
  authorize();
  await onStarted?.(session.id, session.externalTurnId);
  await Promise.race([done, disconnected]);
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
  onStarted?: (sessionId: string, turnId: string) => Promise<void>,
): Promise<string> {
  const deadline = AbortSignal.timeout(120_000);
  const active = AbortSignal.any([signal, deadline]);
  try {
    active.throwIfAborted();
    const id = /^opencode\/([a-z0-9][a-z0-9._-]*-free)$/u.exec(modelId)?.[1];
    if (!id || !prompt.trim() || prompt.length > 1_048_576) throw new Error("Invalid review input");
    return await withPrivateServer(executable, cwd, env, active, (owner, directory) =>
      review(owner, directory, id, prompt, active, onStarted));
  } catch (error) {
    if (signal.aborted) throw new DOMException("OpenCode review cancelled", "AbortError");
    if (deadline.aborted) throw new PatchReviewError("timeout");
    if (error instanceof PatchReviewError) throw error;
    throw new Error("Free OpenCode review unavailable or incomplete");
  }
}

async function withPrivateServer<T>(
  executable: string, cwd: string, env: NodeJS.ProcessEnv, active: AbortSignal,
  run: (owner: OpenCodeServerOwner, directory: string) => Promise<T>,
): Promise<T> {
  const host = await reviewHost(cwd, env, active);
  let owner: OpenCodeServerOwner | undefined;
  const cancel = () => {
    host.fence();
    void host.terminateProcesses(stop);
  };
  active.addEventListener("abort", cancel, { once: true });
  let result: T;
  let quiesced = false;
  try {
    owner = await OpenCodeServerOwner.start({ host, executable, signal: active });
    result = await run(owner, host.workspaceRoot);
  } finally {
    active.removeEventListener("abort", cancel);
    host.fence();
    const [groups] = await Promise.all([host.terminateProcesses(stop), owner?.transport.close()]);
    quiesced = groups.every(group => group.kind === "process_group_quiesced");
  }
  active.throwIfAborted();
  if (!quiesced) throw new Error("OpenCode cleanup failed");
  return result;
}

/** Inspect only the pinned binary's built-in catalog in an empty, credential-free home. */
export async function discoverOpenCodeFreeModels(executable: string, parent?: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const cwd = await mkdtemp(join(tmpdir(), "legioncode-zen-"));
  const deadline = AbortSignal.timeout(20_000);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  try {
    return await withPrivateServer(executable, cwd, {}, signal, async (owner, directory) => {
      const { transport } = owner;
      await transport.subscribe(async () => signal.throwIfAborted());
      const models = await OpenCodePublicFree.models(transport, directory, signal);
      // Let any outstanding provider initialization events drain, then close
      // through stdin EOF just like a settled review, before group verification.
      while (transport.continuity === "ready") {
        signal.throwIfAborted();
        const barrier = transport.observationBarrierRevision();
        if (barrier !== undefined && transport.sealObservationStream(barrier)) {
          if (await owner.shutdownAfterSeal()) return models;
          break;
        }
        await delay(50, undefined, { signal });
      }
      throw new Error("OpenCode catalog stream incomplete");
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
