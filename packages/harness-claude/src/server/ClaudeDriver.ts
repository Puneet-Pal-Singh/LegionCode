import { createHash, timingSafeEqual } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type {
  HarnessDriver,
  HarnessHost,
  HarnessLiveSession,
} from "@repo/harness-core/server";
import { HarnessHostError } from "@repo/harness-core/server";
import {
  HarnessSelectionSchema,
  type HarnessSelection,
} from "@repo/platform-protocol";
import { z } from "zod";
import type { HarnessSession, HarnessQuiescence } from "@repo/worker-protocol";
import { HarnessStartCommandSchema } from "@repo/worker-protocol";
import {
  CLAUDE_AGENT_SDK_VERSION,
  CLAUDE_CODE_VERSION,
  CLAUDE_TRANSPORT_FAMILY,
} from "../settings.js";
import { frozenClaudeLaunchEnvironment } from "./ClaudeAuthentication.js";
import type { ClaudeReviews } from "./ClaudeReviewTools.js";
import { ClaudeSession } from "./ClaudeSession.js";

/** No inherited hooks, helpers, memory, child transcripts, or credentials. */
async function verifyTranscript(config: string, sessionId: string) {
  const roots = await readdir(config, { withFileTypes: true });
  if (roots.length !== 1 || !roots[0]?.isDirectory() || roots[0].name !== "projects")
    throw new HarnessHostError("invalid_launch");
  const projects = join(config, "projects");
  const entries = await readdir(projects, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0]?.isDirectory())
    throw new HarnessHostError("invalid_launch");
  const project = join(projects, entries[0].name);
  const files = await readdir(project, { withFileTypes: true });
  if (files.length !== 1 || !files[0]?.isFile() || files[0].name !== sessionId + ".jsonl")
    throw new HarnessHostError("invalid_launch");
  const path = join(project, files[0].name);
  const info = await lstat(path);
  if (await realpath(path) !== path || !info.isFile() || info.nlink !== 1 ||
      !info.size || info.uid !== process.getuid?.() || (info.mode & 0o077))
    throw new HarnessHostError("invalid_launch");
}

const Binding = z
  .object({
    providerId: z.literal("anthropic"),
    selection: z
      .unknown()
      .transform((value) => HarnessSelectionSchema.parse(value)),
    processGeneration: z.string().uuid(),
    apiKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export interface ClaudeDriverOptions {
  /** Private, verified platform binary selected by the execution host. */
  readonly executable?: string;
  readonly reviews?: ClaudeReviews;
  /** Independent vault evidence for the admitted account, policy and protected launch. */
  readonly resolveBinding: (input: {
    readonly selection: HarnessSelection;
    readonly processGeneration: string;
    readonly signal: AbortSignal;
  }) => Promise<z.infer<typeof Binding>>;
  /** Local custody check after the SDK handshake and before releasing a grant. */
  readonly assertProcess?: (
    host: HarnessHost,
    nativePid: number,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Host must attest the entire execution boundary, including escaped descendants. */
  readonly proveQuiescence: (input: {
    readonly session: HarnessSession;
    readonly timeoutMs: number;
  }) => Promise<HarnessQuiescence>;
}

/** Same thin driver is composed by local App Server and the cloud Node host. */
export class ClaudeDriver implements HarnessDriver {
  readonly kind = "claude" as const;

  private readonly options: ClaudeDriverOptions;

  constructor(options: ClaudeDriverOptions) {
    if (!ClaudeDriver.supportsBinding(options))
      throw new HarnessHostError("invalid_launch");
    this.options = Object.freeze({
      executable: options.executable,
      reviews: options.reviews,
      assertProcess: options.assertProcess?.bind(options),
      resolveBinding: options.resolveBinding.bind(options),
      proveQuiescence: options.proveQuiescence.bind(options),
    });
  }

  static supportsBinding(
    options?: ClaudeDriverOptions,
  ): options is ClaudeDriverOptions {
    return (
      typeof options?.resolveBinding === "function" &&
      typeof options.proveQuiescence === "function"
    );
  }

  async open(
    input: Parameters<HarnessDriver["open"]>[0],
  ): Promise<HarnessLiveSession> {
    const command = HarnessStartCommandSchema.parse(input.command);
    if (input.signal.aborted) throw new HarnessHostError("stale_session");
    const selection = command.selection;
    if (
      selection.harness !== this.kind ||
      selection.transport !== CLAUDE_TRANSPORT_FAMILY ||
      selection.runtimeVersion !== CLAUDE_CODE_VERSION ||
      selection.protocolVersion !== CLAUDE_AGENT_SDK_VERSION ||
      selection.billingSource !== "api_key"
    )
      throw new HarnessHostError("invalid_launch");
    // Same-attempt recovery observes existing work. Only a new local admission
    // with the retired session restored by its host may issue a new prompt.
    const prior = command.resumeSession;
    if (command.mode !== "start" || (prior && (
      !this.options.assertProcess || prior.instanceId !== selection.instanceId ||
      prior.runAttemptId === selection.runAttemptId ||
      prior.processGeneration === input.host.processGeneration ||
      !z.string().uuid().safeParse(prior.externalSessionId).success
    )))
      throw new HarnessHostError("request_unavailable");
    const { host, signal } = input;
    const options = this.options;
    if (
      command.filesystemRoot !== host.workspaceRoot ||
      command.startSnapshot.phase !== "start" ||
      command.startSnapshot.turnId !== selection.turnId ||
      host.mutationsFenced ||
      !Object.isFrozen(host.environment)
    )
      throw new HarnessHostError("invalid_launch");

    try {
      const environment = frozenClaudeLaunchEnvironment(host.environment);
      const binding = Binding.parse(
        await options.resolveBinding({
          selection,
          processGeneration: host.processGeneration,
          signal,
        }),
      );
      if (
        binding.processGeneration !== host.processGeneration ||
        JSON.stringify(binding.selection) !== JSON.stringify(selection) ||
        !timingSafeEqual(
          Buffer.from(binding.apiKeySha256, "hex"),
          createHash("sha256").update(environment.ANTHROPIC_API_KEY!).digest(),
        ) ||
        Object.keys(environment).length !==
          Object.keys(host.environment).length ||
        Object.keys(environment).some(
          (key) => environment[key] !== host.environment[key],
        )
      )
        throw new HarnessHostError("invalid_launch");

      // Never import a prior CLI login, helper or settings from a reused directory.
      const config = await realpath(environment.CLAUDE_CONFIG_DIR!);
      const child = relative(host.instanceDirectory, config);
      if (
        config !== environment.CLAUDE_CONFIG_DIR ||
        !child ||
        isAbsolute(child) ||
        child === ".." ||
        child.startsWith(`..${sep}`)
      )
        throw new HarnessHostError("invalid_launch");
      if (prior) await verifyTranscript(config, prior.externalSessionId);
      else if ((await readdir(config)).length !== 0)
        throw new HarnessHostError("invalid_launch");
    } catch {
      // Never forward vault, schema or filesystem diagnostics to the caller.
      throw new HarnessHostError(
        signal.aborted ? "stale_session" : "invalid_launch",
      );
    }
    if (signal.aborted || host.mutationsFenced)
      throw new HarnessHostError("stale_session");
    return new ClaudeSession({
      ...input,
      command,
      executable: options.executable,
      reviews: options.reviews,
      assertProcess: options.assertProcess,
      proveQuiescence: options.proveQuiescence,
    });
  }
}
