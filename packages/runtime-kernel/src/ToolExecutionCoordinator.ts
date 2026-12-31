import { LifecycleTransitionError, toPublicProtocolError } from "@repo/platform-protocol";
import type {
  ApprovalRequestedPayload,
  ObservedDelegation,
  ItemId,
  ProtocolError,
  Run,
  RunAttemptId,
  ToolCallItemContent,
  Turn,
} from "@repo/platform-protocol";
import type { WorkspaceManifest } from "@repo/workspace-core";
import { bindWorkerPolicy, prepareWorkerApproval, workerActionIdentity } from "./WorkerApproval.js";
import { ApprovalCoordinator, WorkerApprovalWithdrawn } from "./ApprovalCoordinator.js";
import { RuntimeKernelError, toProtocolError } from "./errors.js";
import { isPlanInspectionTool } from "./ports.js";
import type { RuntimeFolderReadScope, ToolAuthorizationPort, WorkerProtocolPort } from "./ports.js";
import { RuntimeLifecycleCoordinator } from "./RuntimeLifecycleCoordinator.js";
import type {
  ProviderStep,
  WorkerToolApproval,
  ToolAuthorizationResult,
  ToolResult,
  WorkerToolResult,
} from "./types.js";
import { mapWorkerResultEvents } from "./WorkerResultEventMapper.js";

function steeringCancellation(): ProtocolError {
  return toPublicProtocolError({
    code: "command_cancelled",
    retryable: false,
    details: { reason: "steering_received" },
  });
}

function failedToolResult(
  toolCallId: ToolCallItemContent["toolCallId"],
  failure: ProtocolError,
  commandOutput?: string,
): ToolResult {
  const { code, message, details, retryable } = failure;
  return { toolCallId, output: {
    error: { code, message, details, retryable },
    ...(commandOutput ? { content: commandOutput } : {}),
  }, failure };
}

type WorkerDispatch = {
  signal: AbortSignal;
  assertLease?: () => Promise<void>;
  checkout: ObservedDelegation["delegationId"];
  childTurnId: string;
};

export class ToolExecutionCoordinator {
  private preparation?: Promise<void>;
  private readonly reviews = new Map<string, NonNullable<ReturnType<typeof prepareWorkerApproval>>>();
  private readonly children = new Map<string, WorkerDispatch & {
    policy?: ReturnType<typeof bindWorkerPolicy>;
    invalidated?: AbortSignal;
  }>();
  constructor(
    private readonly worker: WorkerProtocolPort,
    private readonly authorization: ToolAuthorizationPort & { authorizeWorker?: ToolAuthorizationPort["authorize"] },
    private readonly approvals: ApprovalCoordinator,
    private readonly lifecycle: RuntimeLifecycleCoordinator,
    private readonly beforeDispatch?: () => Promise<void>,
  ) {}

  async executeFileReads(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest,
    reads: readonly Extract<ProviderStep, { kind: "tool_call" }>[],
    signal: AbortSignal,
  ): Promise<ToolResult[]> {
    const admitted: Array<{ itemId: ItemId; toolCall: ToolCallItemContent }> = [];
    for (const [index, { itemId, content }] of reads.entries()) {
      signal.throwIfAborted();
      const decision = await this.authorization.authorize({ run, itemId, toolCall: content });
      if (decision.status !== "rejected" &&
          (decision.toolCall.toolName !== "read_file" ||
           decision.toolCall.toolCallId !== content.toolCallId ||
           decision.toolCall.input.path !== content.input.path)) {
        throw new RuntimeKernelError("invalid_tool_input", "File read identity changed during authorization");
      }
      if (decision.status !== "authorized") {
        // Preserve decisions up to this barrier. Resolve later actions only
        // after the prompt settles so they can reuse any new grant.
        const results: ToolResult[] = [];
        for (const read of admitted) {
          signal.throwIfAborted();
          results.push(await this.executeDecision(
            run, runAttemptId, turn, workspace, read.itemId, read.toolCall,
            { status: "authorized", toolCall: read.toolCall }, signal,
          ));
        }
        signal.throwIfAborted();
        results.push(await this.executeDecision(
          run, runAttemptId, turn, workspace, itemId, content, decision, signal,
        ));
        for (const read of reads.slice(index + 1)) {
          signal.throwIfAborted();
          results.push(await this.execute(run, runAttemptId, turn, workspace, read.itemId, read.content, signal));
        }
        return results;
      }
      admitted.push({ itemId, toolCall: decision.toolCall });
    }

    // Only worker I/O overlaps. Starts and terminal events both retain provider
    // order, including on replay. Never release the lease on observer failure.
    for (const { itemId, toolCall } of admitted) {
      signal.throwIfAborted();
      await this.startCall(itemId, toolCall);
    }
    const siblings = new AbortController();
    const batchSignal = AbortSignal.any([signal, siblings.signal]);
    const operations = admitted.map(async ({ toolCall }) => {
      const output = createLiveToolOutput(this.lifecycle, toolCall.toolCallId, batchSignal);
      try {
        const result = await this.callWorker(run, runAttemptId, turn, workspace, toolCall, null, output, batchSignal);
        if (result.kind === "cancelled") throw new RuntimeKernelError("turn_cancelled", result.reason);
        if (result.kind === "approval_required")
          throw new RuntimeKernelError("worker_failed", "Leased read requested unexpected worker-side approval");
        if (result.kind === "failed" && result.disposition === "terminal") throw this.workerFailure(result.failure);
        return { result, output };
      } finally {
        output.seal();
      }
    });
    try {
      const settled = await Promise.all(operations);
      const results: ToolResult[] = [];
      for (const [index, { result, output }] of settled.entries()) {
        const { itemId, toolCall } = admitted[index]!;
        results.push(await this.settleTool(run, itemId, toolCall, result, output, signal));
      }
      return results;
    } catch (error) {
      siblings.abort();
      await Promise.allSettled(operations);
      throw error;
    }
  }

  private startCall(itemId: ItemId, call: ToolCallItemContent): Promise<void> {
    return this.lifecycle.startToolCall(
      itemId, call.toolCallId, call.toolName, call.input, call.callBatchId, call.display,
    );
  }

  async execute(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    signal?: AbortSignal,
    child?: WorkerDispatch,
  ): Promise<ToolResult> {
    // Bind admission and every live policy recheck to the same grant-free
    // authorizer. A parent-only port cannot authorize private checkout work.
    const authority: ToolAuthorizationPort = child ? {
      workerPermissions: () => this.authorization.workerPermissions?.(),
      authorize: async (input): Promise<ToolAuthorizationResult> => this.authorization.authorizeWorker?.(input) ?? {
        status: "rejected", code: "tool_policy_denied", reason: "Private worker authorization unavailable",
      },
    } : this.authorization;
    const permissions = child && authority.workerPermissions?.();
    const requested = child && workerActionIdentity(toolCall);
    let authorization = await authority.authorize({
      run,
      itemId,
      toolCall,
    });
    if (child) {
      if (authorization.status !== "rejected" &&
          (!permissions || permissions.invalidated.aborted || !requested || requested !== workerActionIdentity(authorization.toolCall))) {
        authorization = { status: "rejected", code: "tool_policy_denied", reason: "Worker scope unavailable" };
      }
      if (authorization.status === "approval_required") {
        const prepared = prepareWorkerApproval(run, turn, runAttemptId, authorization.request,
          child.checkout, child.childTurnId, authorization.toolCall);
        if (!prepared) {
          authorization = { status: "rejected", code: "tool_policy_denied", reason: "Private review unavailable" };
        } else {
          this.reviews.set(toolCall.toolCallId, prepared);
        }
      }
      const policy = permissions && authorization.status !== "rejected"
        ? bindWorkerPolicy(authority, run, itemId, authorization, permissions, child.signal, signal) : undefined;
      this.children.set(toolCall.toolCallId, { ...child, policy, invalidated: permissions?.invalidated });
    }
    try {
      return await this.executeDecision(run, runAttemptId, turn, workspace, itemId, toolCall, authorization, signal);
    } finally {
      if (child) {
        this.children.delete(toolCall.toolCallId);
        this.reviews.delete(toolCall.toolCallId);
      }
    }
  }

  private async executeDecision(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    authorization: ToolAuthorizationResult,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    const canonicalToolCall =
      authorization.status === "rejected" ? toolCall : authorization.toolCall;
    const child = this.children.get(toolCall.toolCallId);
    const release = child
      ? await this.lifecycle.startPrivateToolCall(itemId, canonicalToolCall, child.checkout, child.childTurnId)
      : undefined;
    if (!child) await this.startCall(itemId, canonicalToolCall);
    if (authorization.status === "rejected") {
      release?.();
      // No worker ran. Reject this call and let the provider choose a permitted next step.
      const failure = toProtocolError(new RuntimeKernelError(authorization.code, authorization.reason));
      await this.lifecycle.failToolCall(toolCall.toolCallId, failure);
      return failedToolResult(toolCall.toolCallId, failure);
    }
    try {
      return await this.executeAuthorizedTool(
        run,
        runAttemptId,
        turn,
        workspace,
        itemId,
        canonicalToolCall,
        authorization,
        signal,
      );
    } catch (error) {
      if (error instanceof WorkerApprovalWithdrawn) {
        const failure = toPublicProtocolError({ code: "command_cancelled", retryable: false });
        await this.lifecycle.failToolCall(toolCall.toolCallId, failure);
        return failedToolResult(toolCall.toolCallId, failure);
      }
      if (
        error instanceof RuntimeKernelError &&
        error.code === "turn_cancelled"
      ) {
        throw error;
      }
      if (
        error instanceof RuntimeKernelError &&
        error.code === "approval_denied"
      ) {
        await this.lifecycle.declineToolCall(
          toolCall.toolCallId,
          error.message,
        );
        return failedToolResult(toolCall.toolCallId, toProtocolError(error));
      } else {
        await this.lifecycle.failToolCall(
          toolCall.toolCallId,
          toProtocolError(error),
        );
      }
      throw error;
    } finally {
      release?.();
    }
  }

  private cancelForSteering(workspace: WorkspaceManifest | RuntimeFolderReadScope, call: ToolCallItemContent) {
    // A local wait is a host-issued receipt for an already finished child.
    // Dropping it here loses the only claim on that result. The supervisor
    // still checks the wait ID and attempt. New work remains fenced.
    const collecting = "filesystemRoot" in workspace && workspace.executionLocation === "desktop_local" &&
      call.toolName === "subagent_wait" && Object.keys(call.input).length === 0;
    return !collecting && this.lifecycle.hasPendingThreadInputs();
  }

  private async executeAuthorizedTool(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    authorization: Exclude<ToolAuthorizationResult, { status: "rejected" }>,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    if (this.cancelForSteering(workspace, toolCall)) {
      const failure = steeringCancellation();
      await this.lifecycle.failToolCall(toolCall.toolCallId, failure);
      return failedToolResult(toolCall.toolCallId, failure);
    }
    const approval =
      authorization.status === "approval_required"
        ? await this.requestToolApproval(
            run,
            runAttemptId,
            turn,
            itemId,
            toolCall.toolCallId,
            authorization.request,
            signal,
          )
        : null;
    const liveOutput = createLiveToolOutput(this.lifecycle, toolCall.toolCallId, signal);
    let result: Extract<WorkerToolResult, { kind: "completed" | "failed" }>;
    try {
      result = await this.executeToCompletion(
        run, runAttemptId, turn, workspace, itemId, authorization.toolCall, approval, liveOutput, signal,
      );
    } finally {
      liveOutput.seal();
      // The original worker must settle AND every synchronously admitted append
      // must drain before either success or error reaches terminal handling.
      await liveOutput.drain();
    }
    return this.settleTool(run, itemId, toolCall, result, liveOutput, signal);
  }

  private async settleTool(
    run: Run,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    result: Extract<WorkerToolResult, { kind: "completed" | "failed" }>,
    liveOutput: LiveToolOutput,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    if (result.kind === "failed") {
      const failure = toPublicProtocolError(result.failure);
      if (result.disposition === "terminal") {
        throw this.workerFailure(failure);
      }
      await this.lifecycle.failToolCall(toolCall.toolCallId, failure);
      // Only the same call's persisted, bounded output can accompany the
      // model result. Never relay untrusted error.details or provider prose.
      const command = toolCall.toolName === "run_executable" || toolCall.toolName === "bash" || toolCall.toolName === "shell_session";
      return failedToolResult(toolCall.toolCallId, failure, command ? liveOutput.persistedPrefix() : undefined);
    }
    if (signal?.aborted || this.lifecycle.isTerminal) {
      throw new LifecycleTransitionError(
        "tool_call",
        "active",
        "interrupted",
        "turn was interrupted before tool completion",
      );
    }
    if (this.children.has(toolCall.toolCallId)) {
      await this.lifecycle.completeToolCall(toolCall.toolCallId, { checkout: "private" });
      return { toolCallId: toolCall.toolCallId, output: result.output };
    }
    await this.emitWorkerResultEvents(
      run,
      itemId,
      toolCall,
      result,
      liveOutput.persistedPrefix(),
      liveOutput.remainingBytes(),
    );
    await this.lifecycle.completeToolCall(toolCall.toolCallId, result.output);
    return { toolCallId: toolCall.toolCallId, output: result.output };
  }

  private async requestToolApproval(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    itemId: ItemId,
    toolCallId: ToolCallItemContent["toolCallId"],
    request: ApprovalRequestedPayload,
    signal?: AbortSignal,
  ): Promise<WorkerToolApproval> {
    const prepared = this.reviews.get(toolCallId);
    const requestMetadata = Object.freeze({ ...request.metadata });
    const resolution = await this.approvals.requestAndWait(
      run, runAttemptId, turn, itemId, prepared?.projected ?? request, signal, false,
      this.children.get(toolCallId)?.signal, prepared?.review, this.children.get(toolCallId)?.invalidated,
    );
    return Object.freeze({
      ...resolution, runId: run.id, turnId: turn.id, runAttemptId, toolCallId, requestMetadata,
    });
  }

  private async executeToCompletion(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    approval: WorkerToolApproval | null,
    liveOutput: LiveToolOutput,
    signal?: AbortSignal,
  ): Promise<Extract<WorkerToolResult, { kind: "completed" | "failed" }>> {
    const initial = await this.callWorker(
      run,
      runAttemptId,
      turn,
      workspace,
      toolCall,
      approval,
      liveOutput,
      signal,
    );
    if (initial.kind === "completed") {
      return initial;
    }
    if (initial.kind === "failed") {
      return initial;
    }
    if (initial.kind === "cancelled") {
      throw new RuntimeKernelError("turn_cancelled", initial.reason);
    }
    if (this.children.has(toolCall.toolCallId)) {
      return { kind: "failed", disposition: "recoverable", failure: toPublicProtocolError({ code: "policy_denied" }) };
    }
    if (approval !== null) {
      throw new RuntimeKernelError(
        "approval_retry_required",
        `Worker requested approval again for ${toolCall.toolCallId}`,
      );
    }
    const workerApproval = await this.requestToolApproval(
      run,
      runAttemptId,
      turn,
      itemId,
      toolCall.toolCallId,
      initial.request,
      signal,
    );
    return await this.resolveApprovedRetry(
      run,
      runAttemptId,
      turn,
      workspace,
      toolCall,
      workerApproval,
      liveOutput,
      signal,
    );
  }

  private async resolveApprovedRetry(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    toolCall: ToolCallItemContent,
    approval: WorkerToolApproval,
    liveOutput: LiveToolOutput,
    signal?: AbortSignal,
  ): Promise<Extract<WorkerToolResult, { kind: "completed" | "failed" }>> {
    const result = await this.callWorker(
      run,
      runAttemptId,
      turn,
      workspace,
      toolCall,
      approval,
      liveOutput,
      signal,
    );
    if (result.kind === "approval_required") {
      throw new RuntimeKernelError(
        "approval_retry_required",
        `Worker requested approval again for ${toolCall.toolCallId}`,
      );
    }
    if (result.kind === "failed") {
      return result;
    }
    if (result.kind === "cancelled") {
      throw new RuntimeKernelError("turn_cancelled", result.reason);
    }
    return result;
  }

  private async callWorker(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    workspace: WorkspaceManifest | RuntimeFolderReadScope,
    toolCall: ToolCallItemContent,
    approval: WorkerToolApproval | null,
    liveOutput: LiveToolOutput,
    signal?: AbortSignal,
  ): Promise<WorkerToolResult> {
    if (signal?.aborted) throw new RuntimeKernelError("turn_cancelled", "Turn stopped before worker dispatch");
    const child = this.children.get(toolCall.toolCallId);
    const childSignal = child?.signal;
    if (!childSignal?.aborted && this.beforeDispatch && !this.lifecycle.hasPendingThreadInputs()) {
      // Share one preparation across concurrent reads and retain failures for this attempt.
      await (this.preparation ??= this.beforeDispatch());
      if (signal?.aborted || this.lifecycle.isTerminal)
        throw new RuntimeKernelError("turn_cancelled", "Turn stopped during workspace preparation");
    }
    // A child stop cancels queued actions, including those awaiting approval.
    // Once dispatched, the parent owns the operation and its receipt.
    if (childSignal?.aborted) {
      return { kind: "failed", disposition: "recoverable",
        failure: toPublicProtocolError({ code: "command_cancelled", retryable: false }) };
    }
    // A steer can arrive during approval. Pair each outstanding call with
    // a settled result, including worker retries, before asking the model again.
    if (this.cancelForSteering(workspace, toolCall)) {
      return { kind: "failed", disposition: "recoverable", failure: steeringCancellation() };
    }
    if (child && !child.policy?.current())
      return { kind: "failed", disposition: "recoverable", failure: toPublicProtocolError({ code: "policy_denied" }) };
    let dispatchOpen = true;
    try {
      if (!("filesystemRoot" in workspace)) {
        if (!this.worker.executeFolderTool ||
            !isPlanInspectionTool(toolCall.toolName))
          throw new RuntimeKernelError("tool_policy_denied", "Folder Plan allows only file reads, listings and searches");
        return await this.worker.executeFolderTool({ scope: workspace, toolCall, signal });
      }
      return await this.worker.executeTool({
        runId: run.id, runAttemptId, turnId: turn.id, workspace, toolCall, approval, signal,
        workerCheckout: child?.checkout,
        workerPolicy: child?.policy && { ...child.policy, assertLease: child.assertLease },
        awaitCommandExit: toolCall.toolName === "bash" && this.children.has(toolCall.toolCallId),
        onOutput: this.children.has(toolCall.toolCallId) ? undefined : (delta) => dispatchOpen
          ? liveOutput.onOutput(delta)
          : rejectedOutput("Tool output arrived after its original dispatch settled"),
      });
    } finally {
      dispatchOpen = false;
      await liveOutput.drain();
    }
  }

  private workerFailure(failure: ProtocolError): RuntimeKernelError {
    return new RuntimeKernelError("worker_failed", failure.message, failure);
  }

  private async emitWorkerResultEvents(
    run: Run,
    itemId: ItemId,
    toolCall: ToolCallItemContent,
    result: Extract<WorkerToolResult, { kind: "completed" }>,
    persistedPrefix: string,
    remainingBytes: number,
  ): Promise<void> {
    const projection = mapWorkerResultEvents(
      run,
      itemId,
      result.output,
      result.events,
    );
    // Match the ENTIRE persisted prefix across mapped delta boundaries before
    // removing anything. A partial match must not erase nonduplicate final text.
    let matched = 0;
    for (const delta of projection.outputDeltas) {
      const count = Math.min(delta.length, persistedPrefix.length - matched);
      if (delta.slice(0, count) !== persistedPrefix.slice(matched, matched + count)) { matched = -1; break; }
      matched += count;
      if (matched === persistedPrefix.length) break;
    }
    if (persistedPrefix.length === 0) {
      // Preserve legacy display behavior: ONE append per mapped delta, with
      // the existing lifecycle owner's 4,000-UTF-16 cap. Never expand it here.
      for (const delta of projection.outputDeltas) {
        await this.lifecycle.appendToolOutput(toolCall.toolCallId, delta);
      }
    } else {
      let skip = matched === persistedPrefix.length ? matched : 0;
      const finalParts: string[] = [];
      for (const delta of projection.outputDeltas) {
        if (remainingBytes <= 0) break;
        const count = Math.min(skip, delta.length);
        skip -= count;
        const part = boundedUtf8Prefix(delta.slice(count), remainingBytes);
        if (part.text) finalParts.push(part.text);
        remainingBytes -= part.bytes;
        // Reaching a partial code point at the cap seals the display prefix;
        // later deltas must not fill that space after dropping earlier text.
        if (part.text.length < delta.length - count) break;
      }
      // The combined streamed display is <=64 KiB. Joining the bounded tail
      // before splitting limits this final sequence to at most 17 append events.
      // Only the display is capped: model output and all artifacts stay intact.
      await appendOutputChunks(this.lifecycle, toolCall.toolCallId, finalParts.join(""));
    }
    for (const artifact of projection.artifacts) {
      await this.lifecycle.createArtifact(itemId, artifact);
    }
  }
}

interface LiveToolOutput {
  onOutput(delta: string): Promise<void>;
  drain(): Promise<void>;
  seal(): void;
  persistedPrefix(): string;
  remainingBytes(): number;
}
function rejectedOutput(message: string): Promise<void> {
  const rejected = Promise.reject(new RuntimeKernelError("worker_failed", message));
  void rejected.catch(() => undefined);
  return rejected;
}
function createLiveToolOutput(
  lifecycle: RuntimeLifecycleCoordinator, toolCallId: ToolCallItemContent["toolCallId"], signal?: AbortSignal,
): LiveToolOutput {
  let sealed = false, admittedBytes = 0, persisted = "";
  let admissionFailure: RuntimeKernelError | undefined;
  let tail: Promise<void> = Promise.resolve();
  return {
    onOutput(delta) {
      if (sealed || signal?.aborted || lifecycle.isTerminal) return rejectedOutput("Tool output admission is sealed");
      const bytes = typeof delta === "string" ? new TextEncoder().encode(delta).byteLength : -1;
      if (bytes < 0 || bytes > 16 * 1024 || admittedBytes + bytes > 64 * 1024) {
        admissionFailure = new RuntimeKernelError("worker_failed", "Tool output exceeds its UTF-8 admission limit");
        sealed = true;
        return rejectedOutput(admissionFailure.message);
      }
      if (bytes === 0) return Promise.resolve();
      admittedBytes += bytes;
      // Register synchronously, before persistence can yield. Rejected tails
      // reject all queued successors; no later append can skip a failed prefix.
      const original = tail.then(() => appendOutputChunks(lifecycle, toolCallId, delta, part => { persisted += part; }));
      tail = original;
      void original.catch(() => { sealed = true; });
      return original;
    },
    async drain() { await tail; if (admissionFailure) throw admissionFailure; },
    seal() { sealed = true; },
    persistedPrefix() { return persisted; },
    // Count the admitted deltas, not a re-encoding of their concatenation.
    remainingBytes() { return 64 * 1024 - admittedBytes; },
  };
}
async function appendOutputChunks(
  lifecycle: RuntimeLifecycleCoordinator, toolCallId: ToolCallItemContent["toolCallId"], delta: string,
  persisted?: (part: string) => void,
): Promise<void> {
  // Existing lifecycle owner caps each event at 4,000 UTF-16 code units. Split
  // without bisecting a surrogate pair; each part also fits the 16 KiB byte cap.
  for (let offset = 0; offset < delta.length;) {
    let end = Math.min(offset + 4000, delta.length);
    if (end < delta.length && /[\uD800-\uDBFF]/u.test(delta[end - 1]!) && /[\uDC00-\uDFFF]/u.test(delta[end]!)) end--;
    const part = delta.slice(offset, end);
    await lifecycle.appendToolOutput(toolCallId, part);
    persisted?.(part);
    offset = end;
  }
}

/** Return an exact code-point-safe prefix without encoding/allocating an
 * unbounded final legacy value. UTF-8 replacement cost for lone surrogates is 3. */
function boundedUtf8Prefix(value: string, maximumBytes: number): { text: string; bytes: number } {
  let end = 0, bytes = 0;
  for (const point of value) {
    const code = point.codePointAt(0)!;
    const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + size > maximumBytes) break;
    bytes += size;
    end += point.length;
  }
  return { text: value.slice(0, end), bytes };
}
