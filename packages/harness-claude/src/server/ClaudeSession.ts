import { isDeepStrictEqual } from "node:util";
import type { ClaudeDriverOptions } from "./ClaudeDriver.js";
import { randomUUID } from "node:crypto";
import {
  HarnessHostError,
  ScopedRequestReply,
} from "@repo/harness-core/server";
import type {
  HarnessDriver,
  HarnessLiveSession,
} from "@repo/harness-core/server";
import {
  HarnessControlCommandSchema,
  HarnessSessionSchema,
  HarnessQuiescenceSchema,
  HarnessStartCommandSchema,
} from "@repo/worker-protocol";
import type {
  HarnessControlCommand,
  HarnessSession,
  HarnessObservationPayload,
  HarnessQuiescence,
  HarnessRequestOrigin,
} from "@repo/worker-protocol";
import type {
  HookCallback,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeReviewTools } from "./ClaudeReviewTools.js";
import { ClaudeQuestionRequests } from "./ClaudeQuestionMapper.js";
import { ClaudeEventMapper } from "./ClaudeEventMapper.js";
import { claudePermissionObservation } from "./ClaudePermissionMapper.js";
import { claudeProcessAdapter } from "./sdk/ClaudeProcessAdapter.js";
import { ClaudeQueryRunner } from "./sdk/ClaudeQueryRunner.js";

type Opening = Parameters<HarnessDriver["open"]>[0] &
  Pick<ClaudeDriverOptions, "proveQuiescence" | "executable" | "assertProcess" | "reviews">;
interface NativePermission {
  readonly reply: ScopedRequestReply<boolean>;
  readonly committed: Promise<void>;
  readonly cancel: () => void;
}

/** One admitted attempt's native handles. No canonical state store, event sequencer or lease owner. */
export class ClaudeSession implements HarnessLiveSession {
  readonly session: HarnessSession;
  private readonly mapper: ClaudeEventMapper;
  private readonly reviewTools?: ClaudeReviewTools;
  private readonly questions: ClaudeQuestionRequests;
  private interactionTail: Promise<unknown> = Promise.resolve();
  private pendingInteractions = 0;
  private readonly toolOrigins = new Set<string>();
  private readonly questionInputs = new Map<string, unknown>();
  private readonly permissions = new Map<string, NativePermission>();
  private readonly fingerprint: string;
  private readonly promptId = randomUUID();
  private nativePid: number | undefined;
  private runner: ClaudeQueryRunner | undefined;
  private execution: Promise<void> | undefined;
  private stopped = false;
  private finished = false;
  private deliveryFailed = false;
  private observationIntegrityLost = false;
  private observerDrained = false;
  private foregroundTerminalStarted = false;
  private readonly stoppedSignal = new AbortController();

  constructor(private readonly opening: Opening) {
    this.session = HarnessSessionSchema.parse({
      runAttemptId: opening.command.selection.runAttemptId,
      instanceId: opening.command.selection.instanceId,
      externalSessionId: opening.command.resumeSession?.externalSessionId ?? randomUUID(),
      processGeneration: opening.host.processGeneration,
    });
    this.mapper = new ClaudeEventMapper(
      this.session,
      opening.command.selection,
    );
    if (opening.reviews) {
      this.reviewTools = new ClaudeReviewTools(opening.reviews, async () => {
        await this.assertCurrent(this.stoppedSignal.signal);
        if (this.foregroundTerminalStarted)
          throw new HarnessHostError("stale_session");
      });
    }
    this.questions = new ClaudeQuestionRequests({
      session: this.session,
      authOwnerGeneration: opening.command.selection.authOwnerGeneration,
      active: () => this.active,
      observe: (payload) => this.emit(payload),
    });
    this.fingerprint = JSON.stringify(opening.command);
  }

  private get active(): boolean {
    return (
      !this.stopped &&
      !this.finished &&
      !this.deliveryFailed &&
      !this.opening.signal.aborted &&
      !this.opening.host.mutationsFenced
    );
  }

  execute(input: Parameters<HarnessLiveSession["execute"]>[0]): Promise<void> {
    const command = HarnessStartCommandSchema.parse(input.command);
    if (JSON.stringify(command) !== this.fingerprint)
      return Promise.reject(new HarnessHostError("stale_session"));
    if (this.execution) return this.execution;
    if (input.signal.aborted || !this.active)
      return Promise.reject(new HarnessHostError("stale_session"));
    this.execution = this.run(input.signal);
    return this.execution;
  }

  async observeExisting(
    input: Parameters<HarnessLiveSession["observeExisting"]>[0],
  ): Promise<void> {
    if (input.signal.aborted || !this.execution)
      throw new HarnessHostError("stale_session");
    const abort = () => this.beginStop();
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      await this.execution;
    } finally {
      input.signal.removeEventListener("abort", abort);
    }
  }

  private async assertCurrent(signal: AbortSignal): Promise<void> {
    if (this.opening.assertProcess) {
      if (!this.nativePid) throw new HarnessHostError("invalid_launch");
      await this.opening.assertProcess(this.opening.host, this.nativePid, signal);
    }
    if (!this.active || signal.aborted)
      throw new HarnessHostError("stale_session");
  }

  private async run(signal: AbortSignal): Promise<void> {
    let result: SDKResultMessage | undefined;
    let backgroundFailure = false;
    let providerCompletedAt = new Date().toISOString();
    let observer: Promise<void> | undefined;
    const abort = () => this.beginStop();
    signal.addEventListener("abort", abort, { once: true });
    this.opening.signal.addEventListener("abort", abort, { once: true });
    try {
      const foreground = new Promise<SDKResultMessage>((resolve, reject) => {
        this.runner = new ClaudeQueryRunner({
          pathToClaudeCodeExecutable: this.opening.executable,
          cwd: this.opening.host.workspaceRoot,
          instanceDirectory: this.opening.host.instanceDirectory,
          journalDirectory: this.opening.host.journalDirectory,
          env: this.opening.host.environment,
          model: this.opening.command.selection.modelId,
          sessionId: this.session.externalSessionId,
          resume: this.opening.command.resumeSession !== null,
          // Mandatory policy lives in PreToolUse, including calls the SDK would auto-allow.
          beforeTool: this.beforeTool,
          reviewTools: this.reviewTools,
          canUseTool: async (name, input, origin) => {
            if (
              name === "AskUserQuestion" &&
              this.questionInputs.has(origin.toolUseID)
            ) {
              const expected = this.questionInputs.get(origin.toolUseID);
              this.questionInputs.delete(origin.toolUseID);
              if (isDeepStrictEqual(input, expected))
                return this.interact(origin.signal, () =>
                  this.questions.request(input, origin),
                );
            }
            return {
              behavior: "deny",
              message: "No canonical grant for this native permission origin",
            };
          },
          spawnClaudeCodeProcess: claudeProcessAdapter(async (options) => {
            if (
              !this.active ||
              options.signal.aborted ||
              (this.opening.executable !== undefined &&
                options.command !== this.opening.executable) ||
              options.cwd !== this.opening.host.workspaceRoot
            )
              throw new HarnessHostError("stale_session");
            const supervised = await this.opening.host.launch({
              executable: options.command,
              args: options.args,
            });
            await supervised.ready;
            if (!this.active || options.signal.aborted)
              throw new HarnessHostError("stale_session");
            if (!supervised.child) throw new HarnessHostError("invalid_launch");
            this.nativePid = supervised.nativePid;
            return supervised.child;
          }, this.opening.host.environment),
        });
        observer = this.runner.observe(async (message) => {
          const observedAt = new Date().toISOString();
          if (
            "user_message_uuid" in message &&
            message.user_message_uuid !== undefined &&
            message.user_message_uuid !== this.promptId
          )
            throw new HarnessHostError("stale_session");
          for (const payload of this.mapper.map(message, observedAt))
            await this.emit(payload);
          if (message.type === "result") {
            if (result !== undefined) {
              // Native background completion can drive another root meta turn.
              // It stays in this admitted attempt; never accept another client UUID.
              backgroundFailure ||=
                message.is_error || message.subtype !== "success";
              return;
            }
            result = message;
            providerCompletedAt = observedAt;
            resolve(message);
          }
        });
        void observer.then(
          () => {
            if (!result) reject(new HarnessHostError("stale_session"));
          },
          () => reject(new HarnessHostError("stale_session")),
        );
      });
      // Rejection can precede startup completion; attach immediately, never replay input.
      void foreground.catch(() => undefined);
      await this.runner!.initialize();
      await this.assertCurrent(signal);
      this.runner!.submit({
        type: "user",
        message: { role: "user", content: this.opening.command.prompt },
        parent_tool_use_id: null,
        uuid: this.promptId,
        session_id: this.session.externalSessionId,
      });
      const terminalResult = await foreground;
      // Canonical ingress permits explicit background observations after this fact.
      // Keep the native query and approval/question callbacks alive for owned children.
      await this.emit(
        this.mapper.terminal(terminalResult, this.stopped, providerCompletedAt),
      );
      // Stop has its own bounded task drain. An aborted foreground wait is
      // not itself lost observation evidence when that drain succeeds.
      if (!this.stopped) {
        try {
          await this.runner!.awaitOwnedWork(this.stoppedSignal.signal);
        } catch (error) {
          if (!this.stopped) throw error;
        }
      }
      if (backgroundFailure) throw new HarnessHostError("stale_session");
      await this.runner!.stop();
      // EOF must drain before OS cleanup. Killing first could discard final native
      // notifications, including transcript-write loss needed by recovery.
      if (observer) await this.withDeadline(observer, 2500);
      if (!this.runner!.observationsDrained)
        throw new HarnessHostError("observation_integrity_lost");
      // Stop/EOF can deliver a later root result after the foreground completed.
      // Its sticky failure must fence settlement even when native drain succeeded.
      if (backgroundFailure)
        throw new HarnessHostError("observation_integrity_lost");
      this.observerDrained = true;
      await this.opening.host.terminateProcesses({
        graceMs: 1000,
        killWaitMs: 1000,
      });
      // Native drain alone is not full execution-boundary quiescence evidence.
    } catch {
      // Forced close, a missing native idle, or a rejected sink cannot be repaired
      // by observing physical exit later. Recovery must use the canonical fence.
      this.observationIntegrityLost = true;
      const interrupted = this.stopped || signal.aborted;
      this.beginStop();
      await this.opening.host.terminateProcesses({
        graceMs: 1000,
        killWaitMs: 1000,
      });
      this.runner?.close();
      if (observer)
        await this.withDeadline(observer, 2500).catch(() => undefined);
      if (!this.deliveryFailed && !this.foregroundTerminalStarted) {
        await this.emit({
          kind: "external_terminal",
          providerCompletedAt: new Date().toISOString(),
          status: interrupted ? "interrupted" : "failed",
          itemId: this.mapper.toolItem("terminal"),
          output: "",
          error: {
            code: interrupted ? "command_cancelled" : "provider_unavailable",
            message: interrupted
              ? "Claude execution was interrupted"
              : "Claude execution or observation delivery failed",
            retryable: false,
            correlationId: null,
            details: null,
          },
        });
        return;
      }
      throw new HarnessHostError(
        this.deliveryFailed
          ? "journal_corrupt"
          : interrupted
            ? "stale_session"
            : "process_not_quiescent",
      );
    } finally {
      this.finished = true;
      this.runner?.close();
      this.cancelPermissions();
      signal.removeEventListener("abort", abort);
      this.opening.signal.removeEventListener("abort", abort);
    }
  }

  private readonly beforeTool: HookCallback = async (
    input,
    toolUseId,
    context,
  ) => {
    if (
      input.hook_event_name !== "PreToolUse" ||
      !this.active ||
      input.session_id !== this.session.externalSessionId ||
      (toolUseId !== undefined && toolUseId !== input.tool_use_id) ||
      typeof input.tool_use_id !== "string" ||
      !input.tool_use_id ||
      input.tool_use_id.length > 256 ||
      typeof input.tool_name !== "string" ||
      !input.tool_name ||
      this.toolOrigins.has(input.tool_use_id) ||
      this.toolOrigins.size >= 4096 ||
      context.signal.aborted
    )
      return { continue: false, decision: "block" };
    this.toolOrigins.add(input.tool_use_id);
    for (const payload of this.mapper.toolStarted(
      input.tool_use_id,
      input.tool_name,
      input.tool_input,
    ))
      await this.emit(payload);
    if (!this.active || context.signal.aborted)
      return { continue: false, decision: "block" };
    if (input.mcp_server || input.tool_name.startsWith("mcp__")) {
      // No external MCP server or child inherits the lead's review grant.
      const authorized = !this.foregroundTerminalStarted &&
        input.cwd === this.opening.host.workspaceRoot && this.reviewTools?.authorize(input);
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: authorized ? "allow" : "deny",
          permissionDecisionReason: "Scoped local review tools only",
        },
      };
    }
    if (input.tool_name === "AskUserQuestion") {
      this.questionInputs.set(
        input.tool_use_id,
        structuredClone(input.tool_input),
      );
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason:
            "Question answers require the native scoped input callback",
        },
      };
    }
    const replyTo: HarnessRequestOrigin = {
      session: this.session,
      origin: "claude.PreToolUse",
      requestId: input.tool_use_id,
      authOwnerGeneration: this.opening.command.selection.authOwnerGeneration,
    };
    const approved = await this.interact(context.signal, () =>
      this.ask(replyTo, input.tool_name, context.signal),
    );
    if (approved) await this.assertCurrent(context.signal);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision:
          approved && this.active && !context.signal.aborted ? "allow" : "deny",
        permissionDecisionReason: "Canonical one-shot approval decision",
      },
    };
  };

  private async ask(
    origin: HarnessRequestOrigin,
    toolName: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (
      this.stopped ||
      signal.aborted ||
      this.permissions.has(origin.requestId) ||
      this.permissions.size >= 128
    )
      return false;
    let request: NativePermission | undefined;
    const approved = new Promise<boolean>((resolve) => {
      const reply = new ScopedRequestReply<boolean>(
        origin.requestId,
        origin.origin,
        this.opening.host.processGeneration,
        origin.authOwnerGeneration,
        async (value) => {
          resolve(value);
        },
        () => this.active && !signal.aborted,
      );
      const cancel = () => {
        reply.fence();
        resolve(false);
      };
      const committed = Promise.resolve().then(() =>
        this.emit(
          claudePermissionObservation({
            replyTo: origin,
            parentItemId: this.mapper.toolItem(origin.requestId),
            toolName,
          }),
        ),
      );
      request = { reply, committed, cancel };
      this.permissions.set(origin.requestId, request);
      void committed.catch(cancel);
    });
    const abort = () => request?.cancel();
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await approved;
    } finally {
      signal.removeEventListener("abort", abort);
      this.permissions.delete(origin.requestId);
    }
  }

  async control(
    raw: HarnessControlCommand,
  ): Promise<{ readonly accepted: boolean }> {
    const command = HarnessControlCommandSchema.parse(raw);
    const session =
      command.kind === "reply" || command.kind === "user_input_reply"
        ? command.reply.replyTo.session
        : command.session;
    if (JSON.stringify(session) !== JSON.stringify(this.session))
      throw new HarnessHostError("stale_session");
    if (command.kind === "interrupt" || command.kind === "dispose") {
      this.beginStop();
      return { accepted: true };
    }
    if (command.kind === "steer") return { accepted: false };
    if (command.kind === "user_input_reply") {
      await this.questions.respond(command.reply);
      return { accepted: true };
    }
    const origin = command.reply.replyTo;
    if (
      !this.active ||
      command.reply.grantScope !== undefined ||
      origin.authOwnerGeneration !==
        this.opening.command.selection.authOwnerGeneration
    )
      throw new HarnessHostError("request_unavailable");
    const request = this.permissions.get(origin.requestId);
    if (!request) throw new HarnessHostError("request_unavailable");
    await request.committed;
    await request.reply.reply({
      requestId: origin.requestId,
      origin: origin.origin,
      processGeneration: this.opening.host.processGeneration,
      authOwnerGeneration: origin.authOwnerGeneration,
      value: command.reply.decision === "approved",
    });
    return { accepted: true };
  }

  async awaitQuiescence(input: {
    readonly timeoutMs: number;
  }): Promise<HarnessQuiescence> {
    if (
      !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs < 0 ||
      input.timeoutMs > 60_000
    )
      throw new HarnessHostError("invalid_launch");
    const deadline = Date.now() + input.timeoutMs;
    if (!this.finished) this.beginStop();
    if (this.execution && !this.finished) {
      try {
        await this.withDeadline(
          this.execution.catch(() => undefined),
          Math.max(0, deadline - Date.now()),
        );
      } catch {
        return { status: "unknown", session: this.session, reason: "timeout" };
      }
    }
    const remaining = Math.max(0, deadline - Date.now());
    const cleanup = await this.opening.host.terminateProcesses({
      graceMs: Math.floor(remaining / 2),
      killWaitMs: Math.floor(remaining / 2),
    });
    if (this.deliveryFailed || this.observationIntegrityLost)
      return {
        status: "unknown",
        session: this.session,
        reason: "observation_integrity_lost",
      };
    if (cleanup.some((process) => process.kind === "unknown"))
      return { status: "unknown", session: this.session, reason: "timeout" };
    if (this.execution && !this.observerDrained)
      return {
        status: "unknown",
        session: this.session,
        reason: "transport_lost",
      };
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0)
      return { status: "unknown", session: this.session, reason: "timeout" };
    try {
      const evidence = HarnessQuiescenceSchema.parse(
        await this.withDeadline(
          this.opening.proveQuiescence({ session: this.session, timeoutMs }),
          timeoutMs,
        ),
      );
      if (
        !isDeepStrictEqual(evidence.session, this.session) ||
        (evidence.status === "quiescent" &&
          evidence.observationIntegrity !== "complete")
      ) {
        this.observationIntegrityLost = true;
        return {
          status: "unknown",
          session: this.session,
          reason: "observation_integrity_lost",
        };
      }
      return evidence;
    } catch {
      return {
        status: "unknown",
        session: this.session,
        reason: Date.now() >= deadline ? "timeout" : "unsupported",
      };
    }
  }

  private beginStop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.stoppedSignal.abort();
    this.opening.host.fence();
    this.cancelPermissions();
    void this.runner?.stop().catch(() => undefined);
  }
  private cancelPermissions(): void {
    for (const request of this.permissions.values()) request.cancel();
    this.questionInputs.clear();
    this.questions.cancel();
  }

  private interact<T>(
    signal: AbortSignal,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.pendingInteractions >= 32 || !this.active || signal.aborted)
      return Promise.reject(new HarnessHostError("request_unavailable"));
    this.pendingInteractions++;
    // Current canonical blocking state admits one user interaction at a time.
    const pending = this.interactionTail.then(() => {
      if (!this.active || signal.aborted)
        throw new HarnessHostError("request_unavailable");
      return operation();
    });
    this.interactionTail = pending.catch(() => undefined);
    return pending.finally(() => {
      this.pendingInteractions--;
    });
  }

  private async emit(payload: HarnessObservationPayload): Promise<void> {
    try {
      const background = this.foregroundTerminalStarted;
      if (payload.kind === "external_terminal")
        this.foregroundTerminalStarted = true;
      const observation =
        background &&
        payload.kind !== "external_terminal" &&
        payload.kind !== "quiescence"
          ? { ...payload, background: true as const }
          : payload;
      await this.opening.observe({
        session: this.session,
        externalTurnId: this.promptId,
        payload: observation,
      });
    } catch {
      this.deliveryFailed = true;
      this.beginStop();
      throw new HarnessHostError("journal_corrupt");
    }
  }

  private async withDeadline<T>(
    operation: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new HarnessHostError("process_not_quiescent")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
