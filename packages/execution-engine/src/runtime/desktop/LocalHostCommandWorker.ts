import { ToolCallItemContentSchema, RunSchema, TurnSchema, RunAttemptIdSchema } from "@repo/platform-protocol";
import type { RuntimeKernelDependencies, StartTurnInput, ToolAuthorizationPort, WorkerProtocolPort, WorkerToolResult } from "@repo/runtime-kernel";
import { BASH_TOOL_INPUT_SCHEMA } from "../tools/CodingToolRegistry.js";
import { assertLocalToolAuthorized } from "./LocalToolApproval.js";
import { presentCommandOutput, redactCommandText } from "./CommandOutput.js";
import type { LocalTurnAttemptIdentity } from "./LocalReadOnlyTurnExecutor.js";
import { MacHostBrokerClient, type MacHostCommandAttempt, type MacHostCommandResource } from "./MacHostBrokerClient.js";
import { MacHostBrokerError, macHostMetadataFields, macHostMetadataDigest } from "./MacHostBrokerProtocol.js";
import type { NativeGitMetadataLayout } from "./NativeFilesystemBridge.js";
import type { FileHandle } from "node:fs/promises";

type Input = Parameters<WorkerProtocolPort["executeTool"]>[0];
/** Existing physical writer's borrowed authority. Implemented by its owner, not
 * this worker. Registering a broker resource is not a second lease registry. */
export interface LocalHostCommandAuthority {
  readonly attempt: LocalTurnAttemptIdentity;
  readonly rootDirectory: FileHandle;
  readonly writerLease: FileHandle;
  readonly namespaceDirectory: FileHandle;
  readonly filesystemRoot: string;
  readonly signal: AbortSignal;
  assertCurrent(): Promise<void>;
  readMetadataLayout(input: { readonly signal: AbortSignal; readonly purpose: "mutation" }): Promise<NativeGitMetadataLayout>;
  trackHostResource(resource: MacHostCommandResource): void;
  markUnknown(): void;
}
export interface LocalHostCommandLease {
  withMutationAuthority<T>(workspaceId: LocalTurnAttemptIdentity["workspaceId"],
    operation: (authority: LocalHostCommandAuthority) => Promise<T>): Promise<T>;
}

/** Real C1 consumer for the canonical bash definition. Runtime owns permission,
 * lifecycle, output publication, capture and final settlement. */
export class LocalHostCommandWorker implements WorkerProtocolPort {
  private readonly admission: Pick<StartTurnInput, "run" | "turn" | "runAttemptId">;
  private readonly identity: LocalTurnAttemptIdentity;
  private readonly stopped = new AbortController();
  private readonly pending = new Set<Promise<WorkerToolResult>>();
  private tail: Promise<unknown> = Promise.resolve();
  private resource: MacHostCommandAttempt | null = null;
  private authority: LocalHostCommandAuthority | null = null;
  private unknown = false;
  private commandReceived = false;
  constructor(private readonly options: {
    admission: Pick<StartTurnInput, "run" | "turn" | "runAttemptId">;
    lease: LocalHostCommandLease;
    broker: MacHostBrokerClient;
    toolAuthorization: ToolAuthorizationPort;
    lifecycleEvents: Pick<RuntimeKernelDependencies["lifecycleEvents"], "replay">;
    assertMutationReady: (identity: LocalTurnAttemptIdentity) => Promise<void>;
  }) {
    this.admission = { run: RunSchema.parse(options.admission.run), turn: TurnSchema.parse(options.admission.turn),
      runAttemptId: RunAttemptIdSchema.parse(options.admission.runAttemptId) };
    const { run, turn, runAttemptId } = this.admission;
    if (turn.runId !== run.id || turn.threadId !== run.threadId) throw new MacHostBrokerError("invalid_admission", false);
    this.identity = Object.freeze({ workspaceId: run.workspaceId, threadId: run.threadId,
      runId: run.id, turnId: turn.id, runAttemptId });
  }
  /** Positive startup proof from this original command owner. No broker attempt
   * could have been prepared and intake has never been stopped. */
  isPristineForStartCapture(attempt: LocalTurnAttemptIdentity): boolean {
    return (Object.keys(this.identity) as Array<keyof LocalTurnAttemptIdentity>)
      .every((key) => attempt[key] === this.identity[key]) &&
      !this.commandReceived && !this.stopped.signal.aborted && !this.unknown &&
      this.pending.size === 0 && this.resource === null && this.authority === null;
  }
  executeTool(input: Input): Promise<WorkerToolResult> {
    this.commandReceived = true;
    let captured: Input;
    try { captured = { ...input, workspace: { ...input.workspace }, toolCall: ToolCallItemContentSchema.parse(input.toolCall),
      approval: input.approval ? { ...input.approval } : null }; }
    catch { return Promise.resolve(this.failure("invalid_tool_input", false)); }
    const operation = this.tail.then(() => this.execute(captured)).catch((error: unknown) => {
      if (error instanceof MacHostBrokerError && error.outcomeUnknown) this.markUnknown();
      if (!this.unknown && (this.stopped.signal.aborted || captured.signal?.aborted))
        return { kind: "cancelled" as const, reason: "Local host command interrupted" };
      return this.failure(error instanceof MacHostBrokerError ? error.reason : "host_command_failed", this.unknown);
    });
    this.tail = operation;
    this.pending.add(operation); void operation.then(() => this.pending.delete(operation)); return operation;
  }
  stop(turnId: LocalTurnAttemptIdentity["turnId"], reason = "Local host command interrupted"): void {
    if (turnId !== this.identity.turnId) return;
    if (!this.stopped.signal.aborted) this.stopped.abort(reason);
    if (this.resource) void this.resource.seal().catch(() => this.markUnknown());
  }
  async awaitQuiescence(input: { turnId: LocalTurnAttemptIdentity["turnId"]; timeoutMs: number }): Promise<boolean> {
    if (input.turnId !== this.identity.turnId || !Number.isFinite(input.timeoutMs) || input.timeoutMs < 0 || this.unknown) return false;
    /* This is the kernel's final resource barrier, not a per-command status
     * read. Once called, no later command in this worker can be admitted. */
    this.stop(input.turnId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const proof = (async () => {
      await Promise.all([...this.pending]);
      if (this.resource) await this.resource.seal();
      return !this.unknown && this.pending.size === 0 && (!this.resource || this.resource.quiescent);
    })().catch(() => { this.markUnknown(); return false; });
    try {
      return await Promise.race([proof, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), input.timeoutMs); })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  private async execute(input: Input): Promise<WorkerToolResult> {
    if (this.unknown || this.stopped.signal.aborted) return this.failure("attempt_unavailable", true);
    if (input.toolCall.toolName !== "bash") return this.failure("tool_outside_host_backend", false);
    const validation = BASH_TOOL_INPUT_SCHEMA.safeParse(input.toolCall.input);
    if (!validation.success) return this.failure("invalid_tool_input", false);
    const parsed = validation.data;
    const cwd = parsed.cwd ?? ".";
    if (Buffer.byteLength(parsed.command) > 500 || parsed.command.includes("\0") ||
        Buffer.byteLength(cwd) >= 500 || cwd.includes("\0") ||
        (cwd !== "." && cwd.split("/").some(part => !part || part === "." || part === "..")))
      return this.failure("invalid_tool_input", false);
    try {
      await assertLocalToolAuthorized({ admission: this.admission, lifecycleEvents: this.options.lifecycleEvents,
        toolAuthorization: this.options.toolAuthorization, input, schema: BASH_TOOL_INPUT_SCHEMA });
    } catch {
      input.signal?.throwIfAborted();
      this.stopped.signal.throwIfAborted();
      return this.failure("authorization_denied", false);
    }
    return this.options.lease.withMutationAuthority(this.identity.workspaceId, async (authority) => {
      if (Object.keys(this.identity).some((key) => authority.attempt[key as keyof LocalTurnAttemptIdentity] !== this.identity[key as keyof LocalTurnAttemptIdentity]) ||
          authority.filesystemRoot !== input.workspace.filesystemRoot) throw new MacHostBrokerError("writer_attempt_changed", false);
      const signal = AbortSignal.any([this.stopped.signal, authority.signal, ...(input.signal ? [input.signal] : [])]);
      const abort = () => this.stop(this.identity.turnId);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      try {
        signal.throwIfAborted(); await authority.assertCurrent(); await this.options.assertMutationReady(this.identity);
        signal.throwIfAborted(); await authority.assertCurrent();
        const metadataLayout = await authority.readMetadataLayout({ signal, purpose: "mutation" });
        signal.throwIfAborted(); await authority.assertCurrent();
        if (!this.resource) {
          this.authority = authority;
          try {
            this.resource = this.options.broker.createAttempt({ attempt: this.identity,
              rootDirectory: authority.rootDirectory, writerLease: authority.writerLease, namespaceDirectory: authority.namespaceDirectory, metadataLayout });
            /* Preparation/start are separate. Register before the first request
             * can reserve a UID, provision access or create a target process. */
            authority.trackHostResource(this.resource);
          } catch (error) { this.markUnknown(); if (this.resource) void this.resource.seal().catch(() => undefined); throw error; }
        } else if (this.authority !== authority) throw new MacHostBrokerError("writer_authority_changed", true);
        // Stream only complete redacted stdout lines within the final head
        // budget. Reserve stderr and the tail for the settled result.
        let pending = "", display = "", displayCapped = false, outputOpen = true;
        const onOutput = async (delta: string, channel: "stdout" | "stderr") => {
          if (!outputOpen) throw new Error("Host command output admission is sealed");
          if (displayCapped || channel !== "stdout") return;
          pending += delta;
          if (pending.includes("-----BEGIN") || pending.length > 16 * 1024) {
            displayCapped = true;
            return;
          }
          const end = pending.lastIndexOf("\n") + 1;
          const admitted = redactCommandText(pending.slice(0, end)).replace(/\/(?:Users|home)\/[^/\s]+/gu, "~");
          pending = pending.slice(end);
          if (Buffer.byteLength(display + admitted) > 4000) {
            displayCapped = true;
            return;
          }
          if (!admitted) return;
          display += admitted;
          await input.onOutput?.(admitted);
        };
        let result: Awaited<ReturnType<MacHostCommandAttempt["execute"]>>;
        try { result = await this.resource.execute(input.toolCall.toolCallId, parsed.command, cwd, metadataLayout, onOutput); }
        finally { outputOpen = false; }
        if (!signal.aborted) {
          const after = await authority.readMetadataLayout({ signal, purpose: "mutation" });
          await authority.assertCurrent();
          if (macHostMetadataDigest(macHostMetadataFields(after)) !== macHostMetadataDigest(macHostMetadataFields(metadataLayout)))
            throw new MacHostBrokerError("metadata_layout_changed", true);
        }
        if (signal.aborted) return { kind: "cancelled", reason: "Local command stopped after verified UID and output closure" };
        const output = presentCommandOutput(result, true);
        const remaining = output.content.startsWith(display) ? output.content.slice(display.length) : output.content;
        if (remaining) await input.onOutput?.(remaining);
        if (result.exitCode !== 0 || result.signal !== null || result.timedOut) return { kind: "failed",
          disposition: "recoverable", failure: {
            code: result.timedOut ? "command_timed_out" : "command_failed", message: "The local project command did not succeed",
            retryable: false, correlationId: null, details: output.metadata,
          } };
        return { kind: "completed", output,
          events: output.content ? [{ type: "tool_output_delta", delta: output.content }] : [] };
      } finally { signal.removeEventListener("abort", abort); }
    });
  }
  private markUnknown(): void { this.unknown = true; this.authority?.markUnknown(); }
  private failure(reason: string, uncertain: boolean): WorkerToolResult {
    return { kind: "failed", disposition: uncertain ? "terminal" : "recoverable", failure: {
      code: uncertain ? "internal_error" : reason === "authorization_denied" ? "policy_denied" :
        reason === "invalid_tool_input" ? "validation_failed" : "worker_unavailable",
      message: "Local host execution: " + reason,
      retryable: false, correlationId: null, details: null,
    } };
  }
}
