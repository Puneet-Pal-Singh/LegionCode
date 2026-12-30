import { createHash, timingSafeEqual } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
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
import { ClaudeSession } from "./ClaudeSession.js";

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
    // Recovery must reconcile the prior journal and fence old work before a native resume.
    if (command.mode !== "start" || command.resumeSession !== null)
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
        child.startsWith(`..${sep}`) ||
        (await readdir(config)).length !== 0
      )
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
      assertProcess: options.assertProcess,
      proveQuiescence: options.proveQuiescence,
    });
  }
}
