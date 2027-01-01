import { isAgentTool } from "./ports.js";
import { NativeUserInput } from "./NativeUserInput.js";
import { bootstrapDelegatedRecovery } from "./harness/DelegatedRecoveryBootstrap.js";
import { HarnessSelectionSchema } from "@repo/platform-protocol";
import { HarnessStartCommandSchema } from "@repo/worker-protocol";
import { DelegatedTurnCoordinator, type DelegatedExecutionDependencies } from "./harness/DelegatedTurnCoordinator.js";
import { omitsReadOnlyArtifacts } from "./ReadOnlyArtifactPolicy.js";
import {
  ItemIdSchema,
  LocalSubagentAssignmentSchema, WorkerShellCommandSchema,
  ObservedDelegationSchema,
  RunAttemptIdSchema,
  RunSchema,
  TurnSchema,
  LifecycleEventSchema,
  LifecycleTransitionError,
  type ObservedDelegation,
  type ToolCallItemContent,
  type LifecycleEvent,
  type UsageCostSnapshot,
  type Run,
  type Turn,
  type ResumeWorkspaceUnavailableReason,
} from "@repo/platform-protocol";
import type { WorkspaceManifestRepository } from "@repo/workspace-core";
import type { WorkspaceManifest } from "@repo/workspace-core";
import { ApprovalCoordinator } from "./ApprovalCoordinator.js";
import { CanonicalApprovalDeadlinePort } from "./CanonicalApprovalDeadlinePort.js";
import {
  RuntimeKernelError,
  WorkerAuthorityLost,
  RuntimeLifecycleSettlementError,
  toProtocolError,
} from "./errors.js";
import type {
  ApprovalWaitPort,
  ContextAssemblyPort,
  ContextCompactionMode,
  ContextCompactionPort,
  ProviderPort,
  RuntimeLifecycleEventStore,
  RuntimeGitSnapshotPort,
  RuntimeFolderReadScope,
  RuntimeKernelClock,
  RuntimeHookOrchestrationPort,
  RuntimeTurnArtifactPort,
  ToolAuthorizationPort,
  WorkerProtocolPort,
} from "./ports.js";
import { RuntimeLifecycleCoordinator } from "./RuntimeLifecycleCoordinator.js";
import { readCompletedTurnReplay } from "./RuntimeTerminalReplay.js";
import type { ProviderCallInput, AcceptedThreadInput, StartTurnInput, StartTurnResult, ToolResult } from "./types.js";
import { ToolExecutionCoordinator } from "./ToolExecutionCoordinator.js";
import { reconcileProviderContextBudget } from "./ProviderContextBudget.js";
import {
  TurnArtifactSettlementCoordinator,
  type TurnArtifactSettlementResult,
} from "./TurnArtifactSettlementCoordinator.js";
import { WorkspaceCoordinator } from "./WorkspaceCoordinator.js";

const DEFAULT_MAX_TOOL_CALLS = 32;
const MAX_CONCURRENT_FILE_READS = 4;
const systemClock: RuntimeKernelClock = { now: () => new Date().toISOString() };

export interface RuntimeKernelDependencies {
  readonly lifecycleEvents: RuntimeLifecycleEventStore;
  readonly gitSnapshots?: RuntimeGitSnapshotPort;
  /** Fresh isolated checkout only. Hooks must be observers with no filesystem access. */
  readonly prepareWorkspaceOnFirstTool?: (signal: AbortSignal) => Promise<void>;
  readonly turnArtifacts?: RuntimeTurnArtifactPort;
  /** Explicit opt-in for a backend that cannot mutate the workspace. */
  readonly artifactCapture?: "required" | "omitted_read_only";
  readonly folderReadScope?: RuntimeFolderReadScope;
  readonly workspaceManifests?: Pick<WorkspaceManifestRepository, "getLatestByRunId">;
  readonly contextAssembly?: ContextAssemblyPort;
  readonly contextCompaction?: ContextCompactionPort;
  readonly provider?: ProviderPort;
  readonly worker?: WorkerProtocolPort;
  readonly toolAuthorization?: ToolAuthorizationPort;
  readonly approvals?: ApprovalWaitPort;
  readonly hooks?: RuntimeHookOrchestrationPort;
  readonly producerId: string;
  readonly maxToolCalls?: number;
  readonly clock?: RuntimeKernelClock;
  readonly signal?: AbortSignal;
  readonly delegated?: DelegatedExecutionDependencies;
}

interface PreparedTurn {
  readonly run: Run;
  readonly turn: Turn;
  readonly runAttemptId: StartTurnInput["runAttemptId"];
  readonly workspace: WorkspaceManifest | null;
  readonly folderReadScope: RuntimeFolderReadScope | null;
  readonly lifecycle: RuntimeLifecycleCoordinator;
  readonly artifacts: TurnArtifactSettlementCoordinator | null;
  readonly tools: ToolExecutionCoordinator | null;
  readonly questions: NativeUserInput;
  readonly delegated: DelegatedTurnCoordinator | null;
  readonly executionSignal: AbortSignal;
  agentDispatch?: Promise<unknown>;
  agentShutdown?: Promise<void>;
  shutdownFailureSettlement?: Promise<never>;
  readonly hookTriggerEvents: {
    readonly sessionStart: LifecycleEvent;
    readonly userPromptSubmit: LifecycleEvent;
  } | null;
}

class AgentShutdownError extends RuntimeKernelError {
  constructor(cause: unknown) {
    // Keep private diagnostics outside the protocol error mapper.
    super("worker_failed", "Worker shutdown could not be confirmed", undefined, undefined, { cause });
  }
}

export class RuntimeKernel {
  private readonly workspaces: WorkspaceCoordinator | null;
  private readonly maxToolCalls: number;
  private readonly clock: RuntimeKernelClock;
  private readonly lifecycles = new Map<string, RuntimeLifecycleCoordinator>();
  private readonly approvalCoordinators = new Map<
    string,
    ApprovalCoordinator
  >();
  private readonly artifactSettlements = new Map<
    string,
    TurnArtifactSettlementCoordinator
  >();
  private readonly artifactSettlementEmissions = new Map<
    string,
    Promise<TurnArtifactSettlementResult>
  >();
  private readonly unsafeWorkspaces = new Set<string>();
  private readonly pendingInterrupts = new Map<string, string>();
  private readonly executions = new Map<string, Promise<StartTurnResult>>();
  private readonly preparedTurns = new Map<string, PreparedTurn>();
  private readonly activeContexts = new Map<
    string,
    Awaited<ReturnType<ContextAssemblyPort["assemble"]>>
  >();
  private readonly compactions = new Map<string, Promise<boolean>>();
  private readonly nextCompactionAt = new Map<string, number>();
  private readonly executionControllers = new Map<string, AbortController>();

  constructor(private readonly dependencies: RuntimeKernelDependencies) {
    this.workspaces = dependencies.workspaceManifests ? new WorkspaceCoordinator(dependencies.workspaceManifests) : null;
    this.maxToolCalls = dependencies.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    if (!Number.isSafeInteger(this.maxToolCalls) || this.maxToolCalls < 0) {
      throw new RangeError("maxToolCalls must be a non-negative safe integer");
    }
    this.clock = dependencies.clock ?? systemClock;
    if (dependencies.signal) {
      if (dependencies.signal.aborted) {
        this.abortAllExecutions(dependencies.signal.reason);
      } else {
        dependencies.signal.addEventListener(
          "abort",
          () => this.abortAllExecutions(dependencies.signal?.reason),
          { once: true },
        );
      }
    }
  }

  async acceptThreadInput(input: {
    readonly turnId: Turn["id"];
    readonly accepted: Omit<AcceptedThreadInput, "acceptedSequence">;
    readonly clientInputId: string;
    readonly transcriptMessageId: string;
  }): Promise<number> {
    const delegated = this.preparedTurns.get(input.turnId)?.delegated;
    if (delegated) return delegated.acceptThreadInput(input);
    const lifecycle = this.lifecycles.get(input.turnId);
    if (!lifecycle || !this.dependencies.provider?.enqueueThreadInput) {
      throw new RuntimeKernelError(
        "turn_not_active",
        `Turn ${input.turnId} has no active model input owner`,
      );
    }
    return await lifecycle.acceptThreadInput(
      {
        inputId: input.accepted.inputId,
        clientInputId: input.clientInputId,
        transcriptMessageId: input.transcriptMessageId,
      },
      (acceptedSequence) => {
        this.dependencies.provider?.enqueueThreadInput?.({
          ...input.accepted,
          acceptedSequence,
        });
      },
    );
  }

  async startTurn(input: StartTurnInput): Promise<StartTurnResult> {
    // Rejection must not enter the preparation-failure lifecycle appender.
    const replayed = await this.readLifecycleStart(input);
    if (replayed) return replayed;
    let prepared: PreparedTurn;
    try {
      prepared = await this.prepareTurn(input);
    } catch (error) {
      // A durable local admission must settle even if its workspace was revoked before start.
      if (
        (this.dependencies.artifactCapture === "omitted_read_only" ||
          this.dependencies.worker?.executionCapability === "guarded_mutation") &&
        input.execution?.kind !== "delegated" &&
        input.run.harnessSelection?.selection == null &&
        !this.lifecycles.has(input.turn.id)
      ) {
        const run = RunSchema.parse(input.run);
        const turn = TurnSchema.parse(input.turn);
        const attempt = RunAttemptIdSchema.parse(input.runAttemptId);
        this.assertTurnIdentity(run, turn);
        const lifecycle = this.createLifecycle(run, turn, attempt, input);
        await lifecycle.start();
        if (this.dependencies.signal?.reason instanceof WorkerAuthorityLost) {
          await this.recoverFailedTurn(lifecycle, this.dependencies.signal.reason);
        } else if (this.dependencies.signal?.aborted) {
          await lifecycle.interrupt(cancellationReason(this.dependencies.signal) ?? "Turn interrupted during preparation");
        } else {
          await this.recoverFailedTurn(lifecycle, error);
        }
        this.pendingInterrupts.delete(turn.id);
      }
      if (this.dependencies.signal?.reason instanceof WorkerAuthorityLost) throw this.dependencies.signal.reason;
      throw error;
    }
    this.preparedTurns.set(prepared.turn.id, prepared);
    const pendingReason = this.pendingInterrupts.get(prepared.turn.id);
    this.pendingInterrupts.delete(prepared.turn.id);
    if (pendingReason && !(prepared.executionSignal.reason instanceof WorkerAuthorityLost)) {
      let quiescent = true;
      if (prepared.delegated && input.execution?.kind === "delegated" && input.execution.recovery === "same_attempt" && !prepared.lifecycle.isTerminalDecided) {
        try { await prepared.delegated.stop(); await prepared.delegated.requireQuiescence(); }
        catch { quiescent = false; }
      }
      if (!prepared.lifecycle.isTerminalDecided) await this.interruptPreparedTurn(prepared, pendingReason, quiescent);
      this.executionControllers.delete(prepared.turn.id);
      this.preparedTurns.delete(prepared.turn.id);
      return {
        status: "completed",
        output: "",
        toolCallCount: 0,
        workspace: prepared.workspace,
      };
    }
    const execution = this.executePreparedTurn(prepared);
    this.executions.set(prepared.turn.id, execution);
    try {
      return await execution;
    } finally {
      this.executions.delete(prepared.turn.id);
      this.executionControllers.delete(prepared.turn.id);
      this.preparedTurns.delete(prepared.turn.id);
    }
  }

  private async readLifecycleStart(input: StartTurnInput): Promise<StartTurnResult | undefined> {
    const run = RunSchema.parse(input.run);
    const turn = TurnSchema.parse(input.turn);
    const attempt = RunAttemptIdSchema.parse(input.runAttemptId);
    this.assertTurnIdentity(run, turn);
    this.assertTurnAvailable(turn);
    // This read prevents blind restart; durable admission/checkout claims still
    // exclusively arbitrate concurrent writers. A supplied cursor is no claim.
    const replay = await this.dependencies.lifecycleEvents.replay({
      turnId: turn.id, afterSequence: null, limit: 1,
    });
    this.assertTurnAvailable(turn);
    if (!Array.isArray(replay.events) || replay.events.length > 1)
      throw new RuntimeKernelError("invalid_turn_identity", "Lifecycle preflight exceeded its replay limit");
    const recovery = input.execution?.kind === "delegated" && input.execution.recovery === "same_attempt";
    if (replay.events.length === 0) {
      if (replay.nextSequence !== null || turn.lastEventSequence !== 0 || recovery)
        throw new RuntimeKernelError("invalid_turn_identity", "Empty canonical lifecycle conflicts with the requested cursor or recovery");
      return;
    }
    const parsed = LifecycleEventSchema.safeParse(replay.events[0]);
    if (!parsed.success)
      throw new RuntimeKernelError("invalid_turn_identity", "Canonical lifecycle preflight returned a malformed event");
    const first = parsed.data;
    if (
      first.turnId !== turn.id || first.threadId !== run.threadId ||
      first.runAttemptId !== attempt || first.sequence !== 1 ||
      (replay.nextSequence !== null && replay.nextSequence !== first.sequence)
    )
      throw new RuntimeKernelError("invalid_turn_identity", "Canonical lifecycle preflight has a different identity or sequence");
    if (recovery) return;
    if (input.execution?.kind === "delegated" || run.harnessSelection?.selection != null)
      throw new RuntimeKernelError("turn_already_owned", "Canonical lifecycle history requires explicit supported recovery");
    const replayed = await readCompletedTurnReplay(
      this.dependencies.lifecycleEvents, { ...input, run, turn, runAttemptId: attempt },
      this.dependencies.producerId, first,
    );
    const lifecycle = this.instantiateLifecycle(run, turn, attempt, input);
    await lifecycle.restoreCompletedNativeHistory(replayed.history);
    this.assertTurnAvailable(turn);
    this.lifecycles.set(turn.id, lifecycle);
    return replayed.result;
  }

  private async prepareTurn(input: StartTurnInput): Promise<PreparedTurn> {
    const run = RunSchema.parse(input.run);
    const turn = TurnSchema.parse(input.turn);
    const runAttemptId = RunAttemptIdSchema.parse(input.runAttemptId);
    this.assertTurnIdentity(run, turn);
    this.assertTurnAvailable(turn);
    const recoveryRequested = input.execution?.kind === "delegated" && input.execution.recovery === "same_attempt";
    if (turn.lastEventSequence > 0 && !recoveryRequested) throw new RuntimeKernelError("turn_already_owned", "Existing attempt history requires explicit same-attempt recovery");
    const folderReadScope = this.dependencies.folderReadScope ?? null;
    const isFolder = run.executionCapability === "folder_read_only";
    if (isFolder !== (folderReadScope !== null) || (folderReadScope && (
      folderReadScope.kind !== "folder_read_only" || run.mode !== "plan" ||
      folderReadScope.userId !== run.userId || folderReadScope.workspaceId !== run.workspaceId ||
      folderReadScope.threadId !== run.threadId || folderReadScope.runId !== run.id ||
      folderReadScope.turnId !== turn.id || folderReadScope.runAttemptId !== runAttemptId ||
      folderReadScope.workerId !== run.workerId || folderReadScope.permissionProfileId !== run.permissionProfileId ||
      input.execution !== undefined || run.harnessSelection?.selection != null ||
      this.dependencies.worker?.executionCapability !== "read_only" ||
      !this.dependencies.worker.executeFolderTool || this.dependencies.hooks ||
      this.dependencies.gitSnapshots || this.dependencies.turnArtifacts || this.dependencies.workspaceManifests ||
      this.dependencies.artifactCapture !== "omitted_read_only"
    ))) throw new RuntimeKernelError("invalid_turn_identity", "Folder Plan requires its original read-only runtime scope");
    const workspace = run.executionCapability === "conversation" || isFolder
      ? null : await this.requireWorkspace(run);
    const delegatedInput = input.execution?.kind === "delegated" ? input.execution : null;
    if (!delegatedInput && run.harnessSelection?.selection != null) throw new RuntimeKernelError("invalid_turn_identity", "Admitted delegated selection requires its resolved delegated execution strategy");
    if (delegatedInput) {
      const selection = HarnessSelectionSchema.parse(delegatedInput.selection);
      if (!workspace || !this.dependencies.delegated || selection.userId !== run.userId ||
        selection.workspaceId !== run.workspaceId || selection.threadId !== run.threadId ||
        selection.runId !== run.id || selection.turnId !== turn.id || selection.runAttemptId !== runAttemptId ||
        selection.modelId !== run.modelId || selection.policyId !== run.permissionProfileId) {
        throw new RuntimeKernelError("invalid_turn_identity", "Delegated selection does not match admitted execution");
      }
      const admittedSelection = run.harnessSelection;
      if (!admittedSelection || admittedSelection.selection === null ||
        admittedSelection.environmentId !== selection.environmentId ||
        admittedSelection.selectionRevision !== selection.selectionRevision ||
        admittedSelection.selection.harness !== selection.harness || admittedSelection.selection.instanceId !== selection.instanceId ||
        admittedSelection.selection.connectionId !== selection.connectionId || admittedSelection.selection.modelId !== selection.modelId) {
        throw new RuntimeKernelError("invalid_turn_identity", "Resolved harness binding differs from frozen admitted selection");
      }
      await this.dependencies.delegated.assertActive({ selection, leaseId: delegatedInput.leaseId,
        filesystemRoot: workspace.filesystemRoot });
    }
    const omitArtifacts = omitsReadOnlyArtifacts(this.dependencies, run, input.execution);
    const artifactSettlement = workspace && !omitArtifacts
      ? this.createArtifactSettlement(run, turn, workspace) : null;
    const prepareWorkspace = !delegatedInput && artifactSettlement
      ? this.dependencies.prepareWorkspaceOnFirstTool : undefined;
    const recoverySession = recoveryRequested ? delegatedInput?.resumeSession : null;
    if (recoveryRequested && (!recoverySession || recoverySession.runAttemptId !== runAttemptId || recoverySession.instanceId !== delegatedInput?.selection.instanceId)) {
      throw new RuntimeKernelError("invalid_turn_identity", "Same-attempt recovery requires its exact persisted session");
    }
    const restored = recoverySession && this.dependencies.delegated
      ? await bootstrapDelegatedRecovery({ persistence: this.dependencies.delegated.observations,
          session: recoverySession, turnId: turn.id, minimumSequence: turn.lastEventSequence }) : null;
    const lifecycle = this.createLifecycle(run, turn, runAttemptId, input);
    let startArtifacts: Awaited<ReturnType<TurnArtifactSettlementCoordinator["begin"]>> | undefined;
    try {
      if (restored) {
        await lifecycle.restoreHarnessHistory(restored.recovery.lifecycleEvents);
        artifactSettlement?.restoreCommittedStart(restored.start);
        startArtifacts = restored.start;
      } else if (!prepareWorkspace) startArtifacts = await artifactSettlement?.begin();
    } catch (error) {
      this.lifecycles.delete(turn.id);
      throw error;
    }
    if (artifactSettlement) this.artifactSettlements.set(turn.id, artifactSettlement);
    const approvals = new ApprovalCoordinator(
      this.dependencies.approvals ?? new CanonicalApprovalDeadlinePort(),
      lifecycle,
    );
    this.approvalCoordinators.set(turn.id, approvals);
    const native = delegatedInput ? null : this.requireNativePorts();
    const executionController = new AbortController();
    // No worker can see the checkout before the immutable baseline is durable.
    // A text-only turn never exposes a filesystem and has no diff to settle.
    const beforeDispatch = prepareWorkspace && artifactSettlement ? async () => {
      const { signal } = executionController;
      await prepareWorkspace(signal);
      signal.throwIfAborted();
      const baseline = await artifactSettlement.begin();
      signal.throwIfAborted();
      await lifecycle.captureWorkspaceSnapshot(baseline);
      startArtifacts = baseline;
    } : undefined;
    const tools = native ? new ToolExecutionCoordinator(native.worker, native.toolAuthorization, approvals, lifecycle, beforeDispatch) : null;
    if (this.dependencies.signal?.aborted) {
      executionController.abort(this.dependencies.signal.reason);
    }
    this.executionControllers.set(turn.id, executionController);
    const lifecycleStart = restored ? null : await lifecycle.start();
    if (!restored && startArtifacts) await lifecycle.captureWorkspaceSnapshot(startArtifacts);
    const delegated = delegatedInput && this.dependencies.delegated && workspace && startArtifacts
      ? new DelegatedTurnCoordinator({
          dependencies: this.dependencies.delegated,
          command: HarnessStartCommandSchema.parse({
            mode: restored ? "recover_same_attempt" : "start",
            commandId: `${runAttemptId}:start`, selection: delegatedInput.selection,
            leaseId: delegatedInput.leaseId, startSnapshot: startArtifacts.snapshot,
            filesystemRoot: workspace.filesystemRoot, prompt: delegatedInput.prompt,
            resumeSession: delegatedInput.resumeSession,
          }),
          run, turn, lifecycle, approvals, signal: executionController.signal,
        }) : null;
    return {
      run,
      turn,
      runAttemptId,
      workspace,
      folderReadScope,
      lifecycle,
      delegated,
      get artifacts() { return startArtifacts ? artifactSettlement : null; },
      tools,
      questions: new NativeUserInput(lifecycle, executionController.signal, {
        userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId, turnId: turn.id, runAttemptId,
      }),
      executionSignal: executionController.signal,
      hookTriggerEvents: lifecycleStart ? {
        sessionStart: lifecycleStart.turnStarted,
        userPromptSubmit: lifecycleStart.runAttemptStarted,
      } : null,
    };
  }

  private async executePreparedTurn(
    prepared: PreparedTurn,
  ): Promise<StartTurnResult> {
    const { turn, workspace, lifecycle } = prepared;
    try {
      if (lifecycle.isTerminal) {
        return {
          status: "completed",
          output: "",
          toolCallCount: 0,
          workspace,
        };
      }
      prepared.executionSignal.throwIfAborted();
      await this.runHooks(prepared);
      const result = prepared.delegated
        ? { status: "completed" as const, ...await prepared.delegated.execute() }
        : await this.executeNativePreparedTurn(prepared);
      prepared.executionSignal.throwIfAborted();
      if (lifecycle.isTerminal) {
        throw new LifecycleTransitionError(
          "turn",
          "interrupted",
          "completed",
          "turn was interrupted before successful settlement",
        );
      }
      // Native output is fixed by reserveCompletion. Delegated output still
      // requires the harness to quiesce before its final item can be published.
      const publishBeforeCapture = !prepared.delegated && prepared.artifacts !== null;
      if (!publishBeforeCapture) await this.settleWorkspace(prepared);
      await lifecycle.complete(
        result.output, result.finalItemId, () => !prepared.executionSignal.aborted,
        publishBeforeCapture ? () => this.settleWorkspace(prepared) : undefined,
      );
      return {
        status: result.status,
        output: result.output,
        toolCallCount: result.toolCallCount,
        workspace,
      };
    } catch (error) {
      if (error instanceof AgentShutdownError) {
        return await this.failAgentShutdown(prepared, error);
      }
      if (!lifecycle.isTerminalDecided && !lifecycle.requiresHarnessRecovery) {
        if (!isArtifactSettlementError(error)) {
          const interrupted =
            isTurnCancelled(error) || prepared.executionSignal.aborted;
          const requiresQuiescence = interrupted || prepared.delegated !== null ||
            this.dependencies.worker?.executionCapability === "guarded_mutation";
          let resumeQuiescent = false;
          if (prepared.delegated) {
            try {
              await prepared.delegated.stop();
              await prepared.delegated.requireQuiescence();
              resumeQuiescent = true;
            } catch { /* Unknown quiescence retains checkout ownership for recovery. */ }
          } else {
            resumeQuiescent = requiresQuiescence &&
              (await this.dependencies.worker?.awaitQuiescence?.({ turnId: turn.id, timeoutMs: 500 })) === true;
            if (this.dependencies.worker?.executionCapability === "guarded_mutation" && !resumeQuiescent) {
              await this.awaitGuardedQuiescence(turn.id);
              resumeQuiescent = true;
            }
          }
          await this.settleArtifacts(
            turn.id,
            lifecycle,
            prepared.artifacts,
            true,
            resumeQuiescent,
            requiresQuiescence && !resumeQuiescent
              ? "worker_not_quiescent"
              : undefined,
          );
        }
        if (prepared.executionSignal.reason instanceof WorkerAuthorityLost) {
          await this.recoverFailedTurn(lifecycle, prepared.executionSignal.reason);
          throw prepared.executionSignal.reason;
        }
        if (isTurnCancelled(error) || prepared.executionSignal.aborted) {
          await lifecycle.interrupt(
            this.pendingInterrupts.get(turn.id) ??
              cancellationReason(prepared.executionSignal) ??
              (error instanceof Error ? error.message : "Run interrupted"),
          );
        } else {
          await this.recoverFailedTurn(lifecycle, error);
        }
      }
      if (lifecycle.terminalStatus === "interrupted" &&
        error instanceof LifecycleTransitionError && error.subject === "turn" &&
        error.from === "interrupted" && error.to === "completed"
      ) prepared.executionSignal.throwIfAborted();
      throw error;
    } finally {
      this.activeContexts.delete(turn.id);
      this.compactions.delete(turn.id);
      this.nextCompactionAt.delete(turn.id);
      this.approvalCoordinators.delete(turn.id);
    }
  }

  private requireNativePorts(): { provider: ProviderPort; contextAssembly: ContextAssemblyPort; worker: WorkerProtocolPort; toolAuthorization: ToolAuthorizationPort } {
    const { provider, contextAssembly, worker, toolAuthorization } = this.dependencies;
    if (!provider || !contextAssembly || !worker || !toolAuthorization) throw new RuntimeKernelError("worker_failed", "Native execution requires its configured native ports");
    return { provider, contextAssembly, worker, toolAuthorization };
  }

  private async executeNativePreparedTurn(prepared: PreparedTurn) {
    const { run, turn, runAttemptId, workspace, tools } = prepared;
    if (!tools) throw new RuntimeKernelError("worker_failed", "Native tool ports are unavailable for this strategy");
    let failure: RuntimeKernelError | undefined;
    try {
      return await this.executeLoop(prepared, run, runAttemptId, turn, workspace, tools);
    } catch (error) {
      if (error instanceof RuntimeKernelError && error.code === "provider_failed") failure = error;
      throw error;
    } finally {
      await this.stopAgents(prepared, failure);
    }
  }

  private stopAgents(prepared: PreparedTurn, failure?: RuntimeKernelError): Promise<void> {
    // Stop can outlive the cancellation grace period or race normal finalization.
    // A foreground batch owns its siblings until dispatch settles, even on rejection.
    return prepared.agentShutdown ??= (async () => {
      if (prepared.agentDispatch) await Promise.allSettled([prepared.agentDispatch]);
      try {
        await this.requireNativePorts().provider.stopAgents?.(failure && !prepared.executionSignal.aborted
          ? { kind: "provider_failed", cause: failure.causeError } : { kind: "finalize" });
      } catch (cause) {
        if (!prepared.executionSignal.aborted) throw cause;
        throw new AgentShutdownError(cause);
      }
    })();
  }

  private failAgentShutdown(prepared: PreparedTurn, failure: AgentShutdownError): Promise<never> {
    // The execution loop and Stop can observe the same rejection. Own the
    // failure append once, including when its acknowledgement is uncertain.
    return prepared.shutdownFailureSettlement ??= (async () => {
      const { turn, lifecycle, artifacts } = prepared;
      // Only an explicit interrupt command supplies Stop evidence. Never
      // infer it from a provider error or expose the caller's reason.
      const stopRequested = this.pendingInterrupts.delete(turn.id);
      try {
        if (this.dependencies.worker?.executionCapability === "guarded_mutation") {
          await this.awaitGuardedQuiescence(turn.id);
        }
        try {
          await this.settleArtifacts(turn.id, lifecycle, artifacts, true, false, "worker_not_quiescent");
        } catch (error) {
          // A missing snapshot disposition must not skip the terminal attempt.
          failure = new AgentShutdownError(new AggregateError([failure, error]));
        }
        await this.recoverFailedTurn(lifecycle, failure, stopRequested);
      } catch (error) {
        throw new RuntimeLifecycleSettlementError("failed",
          new AggregateError([failure, error], "Worker shutdown and failure settlement both failed"));
      } finally {
        this.approvalCoordinators.delete(turn.id);
      }
      throw failure;
    })();
  }

  private async runHooks(prepared: PreparedTurn): Promise<void> {
    const hooks = this.dependencies.hooks;
    if (!hooks || !prepared.workspace || !prepared.hookTriggerEvents) return;

    await prepared.lifecycle.attachHooks(hooks, {
      run: prepared.run,
      turn: prepared.turn,
      runAttemptId: prepared.runAttemptId,
      workspace: prepared.workspace,
      signal: prepared.executionSignal,
    }, prepared.hookTriggerEvents);
  }

  async interruptTurn(turnId: Turn["id"], reason: string): Promise<void> {
    const lifecycle = this.lifecycles.get(turnId);
    if (!lifecycle) {
      throw new RuntimeKernelError(
        "turn_not_active",
        `Turn ${turnId} is not owned by this runtime kernel`,
      );
    }
    if (lifecycle.isTerminalDecided) return;

    this.pendingInterrupts.set(turnId, reason);
    this.executionControllers
      .get(turnId)
      ?.abort(new DOMException(reason, "AbortError"));
    const delegated = this.preparedTurns.get(turnId)?.delegated;
    if (delegated) await delegated.stop();
    const execution = this.executions.get(turnId);
    let executionSettled = !execution;
    if (execution) {
      try {
        if (this.dependencies.worker?.executionCapability === "guarded_mutation") {
          await execution;
        } else {
          await withBoundedCancellationSettlement(execution);
        }
        executionSettled = true;
      } catch (error) {
        if (error instanceof AgentShutdownError || (!isTurnCancelled(error) && !lifecycle.isTerminal)) {
          throw error;
        }
      }
    }

    if (!lifecycle.isTerminal) {
      const prepared = this.preparedTurns.get(turnId);
      if (!prepared) {
        throw new RuntimeKernelError(
          "turn_not_active",
          `Turn ${turnId} has not reached runtime preparation`,
        );
      }
      // Bound unrelated tools, but never abandon admitted agents or their
      // lifecycle appends. Draining them does not prove workspace quiescence.
      if (!executionSettled && !prepared.delegated) {
        try {
          await this.stopAgents(prepared);
        } catch (error) {
          if (error instanceof AgentShutdownError) return this.failAgentShutdown(prepared, error);
          throw error;
        }
        if (lifecycle.isTerminal) return;
      }
      this.pendingInterrupts.delete(turnId);
      let quiescent = false;
      if (prepared.delegated) {
        try { await prepared.delegated.requireQuiescence(); quiescent = true; }
        catch { /* No release or immutable snapshot while mutation may continue. */ }
      } else {
        quiescent = executionSettled && (await this.dependencies.worker?.awaitQuiescence?.({ turnId, timeoutMs: 500 })) === true;
      }
      await this.interruptPreparedTurn(prepared, reason, quiescent);
    }
  }

  getTurnTerminalStatus(turnId: Turn["id"]): RuntimeLifecycleCoordinator["terminalStatus"] {
    return this.lifecycles.get(turnId)?.terminalStatus ?? null;
  }

  isTurnTerminal(turnId: Turn["id"]): boolean {
    return this.getTurnTerminalStatus(turnId) !== null;
  }

  isTurnReady(turnId: Turn["id"]): boolean {
    return this.lifecycles.has(turnId) && this.executions.has(turnId);
  }

  /**
   * Records an interrupt requested after this kernel was constructed but
   * before startTurn has created its lifecycle coordinator. The request is
   * consumed by startTurn and settled through the same canonical lifecycle.
   */
  requestInterruptBeforeStart(turnId: Turn["id"], reason: string): void {
    this.pendingInterrupts.set(turnId, reason);
  }

  private abortAllExecutions(reason: unknown): void {
    for (const controller of this.executionControllers.values()) {
      controller.abort(reason);
    }
  }

  readWorkerApproval(scope: import("@repo/platform-protocol").WorkerApprovalScope) {
    return this.approvalCoordinators.get(scope.turnId)?.readWorkerApproval(scope);
  }

  async resolveApproval(
    turnId: Turn["id"],
    approvalId: Parameters<ApprovalCoordinator["resolve"]>[0],
    resolution: Parameters<ApprovalCoordinator["resolve"]>[1],
  ): Promise<void> {
    const approvals = this.approvalCoordinators.get(turnId);
    if (!approvals) {
      throw new RuntimeKernelError(
        "turn_not_active",
        `Turn ${turnId} is not owned by this runtime kernel`,
      );
    }
    await approvals.resolve(approvalId, resolution);
  }

  /** Bind this actual canonical callback into HarnessRecovery before retiring a
   * damaged journal. A physical stop alone is never a successful resolution. */
  async resolveObservationIntegrity(input: {
    readonly command: import("@repo/worker-protocol").HarnessStartCommand;
    readonly session: import("@repo/worker-protocol").HarnessSession;
    readonly signal: AbortSignal;
  }): Promise<import("./harness/DelegatedHarnessPort.js").HarnessObservationRecovery> {
    const delegated = this.preparedTurns.get(input.command.selection.turnId)?.delegated;
    if (!delegated) throw new RuntimeKernelError("turn_not_active", "No canonical delegated owner exists for integrity resolution");
    return delegated.resolveObservationIntegrity(input);
  }

  async respondUserInput(input: {
    readonly turnId: Turn["id"];
    readonly requestId: string;
    readonly response: import("@repo/platform-protocol").JsonRecord;
    readonly claimToken?: string;
    readonly respondedBy: import("@repo/platform-protocol").UserId | null;
  }): Promise<void> {
    const prepared = this.preparedTurns.get(input.turnId);
    if (!prepared) throw new RuntimeKernelError("turn_not_active", "No active user input owner");
    if (prepared.delegated) {
      return prepared.delegated.respondUserInput(input.requestId, input.response, input.respondedBy);
    }
    await prepared.questions.respond(input.requestId, input.response, input.respondedBy, input.claimToken);
  }

  async compactTurn(
    turnId: Turn["id"],
    mode: ContextCompactionMode,
  ): Promise<void> {
    const prepared = this.preparedTurns.get(turnId);
    const context = this.activeContexts.get(turnId);
    if (!prepared || !context || prepared.lifecycle.isTerminal) {
      throw new RuntimeKernelError(
        "turn_not_active",
        `Turn ${turnId} is not active in the runtime kernel`,
      );
    }
    const existing = this.compactions.get(turnId);
    if (existing) {
      await existing;
      return;
    }
    await this.runCompaction(prepared, context, mode);
  }

  private async executeLoop(
    prepared: PreparedTurn,
    run: Run,
    runAttemptId: StartTurnInput["runAttemptId"],
    turn: Turn,
    workspace: WorkspaceManifest | null,
    tools: ToolExecutionCoordinator,
  ): Promise<
    Omit<StartTurnResult, "workspace"> & { finalItemId: ProviderStepItemId }
  > {
    const dispatched = new Set<string>();
    const toolResults: ToolResult[] = [];
    let previewNumber = 0;
    let privateWorkerContext = false;
    // Background inspections can arrive between provider steps. Read the
    // shared owner's current balance at each admission, never a snapshot.
    const availableCalls = () => this.maxToolCalls -
      (this.requireNativePorts().provider.reservedWorkerReviews?.() ?? 0);
    // A child may report a dispatched tool in a subsequent iteration.
    // All callbacks must share one counter rather than a per-iteration binding.
    let toolCallCount = 0;
    let refundedReviews = 0;
    for (; toolCallCount <= this.maxToolCalls; toolCallCount += 1) {
      prepared.executionSignal.throwIfAborted();
      const refreshContext = async (): ReturnType<ContextAssemblyPort["assemble"]> => {
        // A manual compaction may finish while assembly reads the transcript.
        // Never overwrite its boundary with an older projection.
        await this.compactions.get(turn.id);
        const previous = this.activeContexts.get(turn.id);
        const refreshed = await this.assembleContext(
          run, turn, workspace, toolResults, prepared.executionSignal,
        );
        await this.compactions.get(turn.id);
        if (previous !== this.activeContexts.get(turn.id)) return refreshContext();
        this.activeContexts.set(turn.id, refreshed);
        await this.maybeAutomaticallyCompact(prepared, refreshed);
        return this.activeContexts.get(turn.id) ?? refreshed;
      };
      // Tool siblings belong to the same inference. They still cross every
      // dispatch boundary, but only the next inference needs a new projection.
      const queuedContext = this.requireNativePorts().provider.hasQueuedToolCalls?.()
        ? this.activeContexts.get(turn.id)
        : undefined;
      let dispatchedContext = queuedContext ?? await refreshContext();
      let previewId: ProviderStepItemId | undefined;
      const store = this.dependencies.lifecycleEvents;
      const providerInput = {
        workerDelivery: store.workerDelivery ? async command => {
          prepared.executionSignal.throwIfAborted();
          return store.workerDelivery!({
            userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
            runId: run.id, turnId: turn.id, runAttemptId,
          }, command);
        } : undefined,
        steeringPending: () => prepared.lifecycle.hasPendingThreadInputs(),
        executeWorkerAction: workspace && run.mode === "auto_edit" && run.executionCapability === "repository"
          ? async (call: ToolCallItemContent, signal: AbortSignal, owner: ObservedDelegation,
              options?: Parameters<NonNullable<ProviderCallInput["executeWorkerAction"]>>[3]) => {
            prepared.executionSignal.throwIfAborted();
            const shell = Boolean(options?.onShellOutput) && workspace.executionLocation === "desktop_local" &&
              call.toolName === "bash" && WorkerShellCommandSchema.safeParse(call.input).success;
            const verification = !options?.onShellOutput && call.toolName === "bash" && Object.keys(call.input).length === 1 &&
              LocalSubagentAssignmentSchema.shape.verification.unwrap().safeParse(call.input.command).success;
            // Account for collection and unread proposals against the independent
            // kernel limit too. The current provider step still needs its slot.
            const reserved = options?.reservedToolCalls ?? 0;
            if (signal.aborted || (call.toolName !== "edit_file" && !verification && !shell) || dispatched.has(call.toolCallId) ||
                !Number.isSafeInteger(reserved) || reserved < 0 ||
                toolCallCount + 1 + reserved >= this.maxToolCalls) return false;
            dispatched.add(call.toolCallId);
            toolCallCount++;
            const record = (state: "running" | "completed" | "interrupted" | "failed") =>
              (options?.observe ?? (event => prepared.lifecycle.recordObservedDelegation(event)))(ObservedDelegationSchema.parse({
                ...owner, workerAction: {
                  checkout: "private",
                  id: call.toolCallId, tool: shell ? "request_shell" : verification ? "request_verification" : "request_edit", state,
                },
              }));
            // Approval and refusal can expose private context before execution succeeds.
            privateWorkerContext = true;
            await record("running");
            let result: ToolResult;
            try {
              result = await tools.execute(run, runAttemptId, turn, workspace,
                ItemIdSchema.parse("itm_" + call.toolCallId.slice(9)), call,
                prepared.executionSignal, {
                  signal, checkout: owner.delegationId, childTurnId: owner.childTurnId ?? owner.delegationId,
                  assertLease: options?.assertLease,
                });
            } catch (error) {
              if (!prepared.executionSignal.aborted && !prepared.lifecycle.isTerminalDecided) {
                try {
                  await record(isTurnCancelled(error) ? "interrupted" : "failed");
                } catch (receiptError) {
                  // Keep the worker's protocol cause intact. A second failure
                  // writing the observation must not become a provider error.
                  if (error instanceof RuntimeKernelError) {
                    throw new RuntimeKernelError(error.code, error.message, error.causeError,
                      error.providerProgress, { cause: receiptError });
                  }
                  throw new AggregateError([error, receiptError], "Worker action and receipt both failed");
                }
              }
              throw error;
            }
            const metadata = result.output.metadata;
            const unfinished = (verification || shell) && metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
              "sessionId" in metadata && metadata.status !== "exited";
            const completed = !result.failure && !unfinished;
            await record(completed ? "completed" : result.failure?.code === "command_cancelled" ? "interrupted" : "failed");
            if (completed && shell && typeof result.output.content === "string")
              options?.onShellOutput?.(result.output.content.slice(0, 16384));
            return completed;
          } : undefined,
        onLocalWorkerMessage: async ({ delegationId, title, childTurnId, messageTarget, messagesApplied }) => {
          prepared.executionSignal.throwIfAborted();
          privateWorkerContext = true;
          await prepared.lifecycle.recordObservedDelegation(ObservedDelegationSchema.parse({
            provider: "native", status: "working", reportedModel: null, providerChildId: delegationId,
            delegationId, title, childTurnId,
            ...(messagesApplied === undefined ? { messageTarget } : { messagesApplied }),
          }));
        },
        onIntermediateUsage: async (usage: UsageCostSnapshot) => {
          prepared.executionSignal.throwIfAborted();
          await prepared.lifecycle.updateUsage(usage);
        },
        hasPrivateWorkerContext: () => privateWorkerContext,
        onVisibleDelta: (delta: string) => {
          if (privateWorkerContext) return Promise.resolve();
          previewId ??= ItemIdSchema.parse(`itm_${turn.id.slice(4)}_preview_${++previewNumber}`);
          return prepared.lifecycle.appendPreview(previewId, delta, prepared.executionSignal);
        },
        discardPreview: async () => {
          await prepared.lifecycle.discardPreview();
          previewId = undefined;
        },
        run,
        runAttemptId,
        turn,
        workspace,
        context: dispatchedContext,
        toolResults,
        signal: prepared.executionSignal,
        refreshContext: async () => {
          dispatchedContext = await refreshContext();
          return dispatchedContext;
        },
        onThreadInputsApplied: async (inputs: readonly import("./types.js").AppliedThreadInput[]) => {
          for (const input of inputs) {
            await prepared.lifecycle.applyThreadInput({
              inputId: input.inputId,
              acceptedSequence: input.acceptedSequence,
              modelStep: input.modelStep,
              contextRevision: input.contextRevision,
            });
          }
        },
      } satisfies ProviderCallInput;
      let step: Awaited<ReturnType<ProviderPort["generateNext"]>>;
      try {
        prepared.executionSignal.throwIfAborted();
        const { provider } = this.requireNativePorts();
        try {
          step = await provider.generateNext(providerInput);
        } catch (error) {
          prepared.executionSignal.throwIfAborted();
          if (!this.dependencies.contextCompaction || !isContextOverflow(error)) throw error;
          // Stay within this provider step. Never replay the tool dispatch loop.
          const current = this.activeContexts.get(turn.id) ?? dispatchedContext;
          const reduced = await this.runCompaction(prepared, current, "automatic", true);
          const smaller = this.activeContexts.get(turn.id);
          if (!reduced || !smaller) throw error;
          prepared.executionSignal.throwIfAborted();
          dispatchedContext = smaller;
          step = await provider.generateNext({ ...providerInput, context: smaller });
        }
        prepared.executionSignal.throwIfAborted();
      } catch (error) {
        if (error instanceof RuntimeKernelError) throw error;
        if (prepared.executionSignal.aborted) {
          throw new RuntimeKernelError("turn_cancelled", "Turn stopped during provider execution", error);
        }
        throw new RuntimeKernelError(
          "provider_failed",
          error instanceof Error && error.message.trim()
            ? error.message
            : "Model provider request failed",
          error,
          { streamed: previewId !== undefined, toolsRan: toolResults.length > 0 },
        );
      }
      if (step.usage) {
        const lifecycle = this.lifecycles.get(turn.id);
        if (!lifecycle) {
          throw new RuntimeKernelError(
            "turn_not_active",
            `Turn ${turn.id} has no lifecycle coordinator`,
          );
        }
        await lifecycle.updateUsage(step.usage);
        // A manual compaction can replace the projection during inference.
        // Record usage above, but only update the budget for the input actually sent.
        const providerBudget = this.activeContexts.get(turn.id) === dispatchedContext
          ? reconcileProviderContextBudget(dispatchedContext.budgetSnapshot, step.usage)
          : undefined;
        if (providerBudget) {
          const measuredContext = {
            ...dispatchedContext,
            budgetSnapshot: providerBudget,
          };
          this.activeContexts.set(turn.id, measuredContext);
          await lifecycle.updateContextBudget(providerBudget);
        }
      }
      if (step.kind === "complete") {
        const reserved = await prepared.lifecycle.reserveCompletion(
          () => this.requireNativePorts().provider.hasPendingThreadInputs?.() ?? false,
        );
        if (!reserved) {
          await prepared.lifecycle.discardPreview();
          const flushed = await this.requireNativePorts().provider.flushThreadInputs?.();
          if (flushed) {
            toolCallCount -= 1;
            continue;
          }
          throw new RuntimeKernelError(
            "turn_not_active",
            `Turn ${turn.id} could not reserve terminal settlement`,
          );
        }
        if (step.reasoning && !privateWorkerContext) {
          const lifecycle = this.lifecycles.get(turn.id);
          if (!lifecycle) {
            throw new RuntimeKernelError(
              "turn_not_active",
              `Turn ${turn.id} has no lifecycle coordinator`,
            );
          }
          await lifecycle.appendAssistantReasoning(
            ItemIdSchema.parse(
              `itm_${turn.id.slice(4)}_reasoning_${toolCallCount + refundedReviews}`,
            ),
            step.reasoning.text,
            step.reasoning.displaySafe,
          );
        }
        return {
          status: "completed",
          output: step.output,
          toolCallCount,
          finalItemId: step.itemId,
        };
      }
      if (toolCallCount >= availableCalls()) {
        throw new RuntimeKernelError(
          "tool_loop_limit_exceeded",
          `Turn ${turn.id} exceeded ${this.maxToolCalls} tool calls`,
        );
      }
      if (dispatched.has(step.content.toolCallId)) {
        throw new RuntimeKernelError("invalid_tool_input", "Repeated tool call identity");
      }
      const proposesCloud = step.content.toolName === "propose_cloud_work";
      const exchange = ["read_chat", "send_message_to_chat", "wait_for_chat", "start_child_chats"].includes(step.content.toolName);
      if ((step.content.toolName === "request_user_input" || proposesCloud || exchange) !== (step.userInput !== undefined) ||
          exchange !== Boolean(step.userInput?.chatExchange) ||
          (exchange && step.userInput?.chatExchange?.action !== step.content.toolName) ||
          proposesCloud !== Boolean(step.userInput?.cloudAssignments)) {
        throw new RuntimeKernelError("invalid_tool_input", "Question tool and form must match");
      }
      if (exchange) privateWorkerContext = true;
      dispatched.add(step.content.toolCallId);
      if (!step.commentary || privateWorkerContext) await prepared.lifecycle.discardPreview();
      if (step.commentary && !privateWorkerContext) {
        const lifecycle = this.lifecycles.get(turn.id);
        if (!lifecycle) {
          throw new RuntimeKernelError(
            "turn_not_active",
            `Turn ${turn.id} has no lifecycle coordinator`,
          );
        }
        await lifecycle.appendAssistantCommentary(
          ItemIdSchema.parse(
            `itm_${turn.id.slice(4)}_commentary_${toolCallCount + refundedReviews}`,
          ),
          step.commentary,
        );
      }
      if (step.reasoning && !privateWorkerContext) {
        const lifecycle = this.lifecycles.get(turn.id);
        if (!lifecycle) {
          throw new RuntimeKernelError(
            "turn_not_active",
            `Turn ${turn.id} has no lifecycle coordinator`,
          );
        }
        await lifecycle.appendAssistantReasoning(
          ItemIdSchema.parse(
            `itm_${turn.id.slice(4)}_reasoning_${toolCallCount + refundedReviews}`,
          ),
          step.reasoning.text,
          step.reasoning.displaySafe,
        );
      }
      if (step.userInput !== undefined) {
        // A conversation request is never sent to a workspace executor.
        const toolCallId = step.content.toolCallId;
        const output = await prepared.questions.ask(step.itemId, toolCallId, step.userInput, proposesCloud ? {
          owner: { userId: prepared.run.userId, threadId: prepared.run.threadId, turnId: turn.id, runAttemptId: prepared.runAttemptId },
          assignments: step.content.input.assignments,
        } : undefined);
        toolResults.push({ toolCallId, output });
        continue;
      }
      if (isAgentTool(step.content.toolName)) {
        const { provider } = this.requireNativePorts();
        if (!provider.spawnAgents) {
          throw new RuntimeKernelError("tool_policy_denied", "Provider delegation is unavailable.");
        }
        if (providerInput.steeringPending() && step.content.toolName !== "list_agents" &&
            step.content.toolName !== "wait_agent") {
          if (provider.cancelQueuedWorkerReview?.(step.content.toolCallId)) {
            // Refund the loop increment without reusing durable item IDs.
            toolCallCount--;
            refundedReviews++;
          }
          toolResults.push({ toolCallId: step.content.toolCallId, output: {
            cancelled: true, reason: "steering_received",
          } });
          continue;
        }
        // Inspections, mailbox reports and proposal reviews can all supply
        // private evidence without ever performing a mutation.
        privateWorkerContext = true;
        prepared.executionSignal.throwIfAborted();
        const dispatch = provider.spawnAgents(providerInput, step.content, event => {
          const payload = ObservedDelegationSchema.parse(event);
          if (payload.provider !== "native") {
            throw new RuntimeKernelError("invalid_tool_input", "Native dispatch requires native worker evidence");
          }
          const read = payload.inspection;
          // The batch itself consumes the loop increment. Count each distinct
          // child request once, before dispatch, including denied requests.
          if (read && (read.state === "running" || read.state === "denied")) {
            if (dispatched.has(read.id)) {
              throw new RuntimeKernelError("invalid_tool_input", "Repeated inspection identity");
            }
            if (toolCallCount + 1 >= availableCalls()) {
              throw new RuntimeKernelError("tool_loop_limit_exceeded", "Inspection exceeds turn limit");
            }
            dispatched.add(read.id);
            toolCallCount++;
          }
          return prepared.lifecycle.recordObservedDelegation(payload);
        });
        prepared.agentDispatch = dispatch;
        try {
          const output = await dispatch;
          prepared.executionSignal.throwIfAborted();
          toolResults.push({ toolCallId: step.content.toolCallId, output });
        } finally {
          delete prepared.agentDispatch;
        }
        continue;
      }
      const toolScope = workspace ?? prepared.folderReadScope;
      if (!toolScope) {
        throw new RuntimeKernelError("tool_policy_denied", "Select a project before using repository tools.");
      }
      const { worker, provider } = this.requireNativePorts();
      const firstPath = step.content.input.path;
      if (workspace && worker.leasedFileReads && !this.dependencies.hooks &&
          step.content.toolName === "read_file" && step.content.callBatchId &&
          typeof firstPath === "string" && firstPath) {
        // Reserve a contiguous window before dispatch. Drain every sibling via
        // the normal provider so cost, cancellation and identity checks still run.
        const reads = [step];
        const paths = new Set([firstPath]);
        while (reads.length < MAX_CONCURRENT_FILE_READS && toolCallCount + 1 < availableCalls() &&
               !prepared.lifecycle.hasPendingThreadInputs()) {
          const path = provider.queuedFileReadPath?.();
          if (!path || paths.has(path)) break;
          const next = await provider.generateNext(providerInput);
          prepared.executionSignal.throwIfAborted();
          if (next.kind !== "tool_call" || next.content.toolName !== "read_file" ||
              next.content.input.path !== path || next.content.callBatchId !== step.content.callBatchId ||
              next.userInput || next.commentary || next.reasoning || next.usage ||
              dispatched.has(next.content.toolCallId)) {
            throw new RuntimeKernelError("invalid_tool_input", "Invalid queued file read");
          }
          paths.add(path);
          dispatched.add(next.content.toolCallId);
          reads.push(next);
          toolCallCount += 1;
        }
        if (reads.length > 1) {
          toolResults.push(...await tools.executeFileReads(
            run, runAttemptId, turn, workspace, reads, prepared.executionSignal,
          ));
          continue;
        }
      }
      toolResults.push(
        await tools.execute(
          run,
          runAttemptId,
          turn,
          toolScope,
          step.itemId,
          step.content,
          prepared.executionSignal,
        ),
      );
    }
    throw new RuntimeKernelError(
      "tool_loop_limit_exceeded",
      `Turn ${turn.id} exceeded its tool loop limit`,
    );
  }

  private async assembleContext(
    run: Run,
    turn: Turn,
    workspace: WorkspaceManifest | null,
    toolResults: readonly ToolResult[],
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<ContextAssemblyPort["assemble"]>>> {
    const previousContext = this.activeContexts.get(turn.id);
    const context = await this.requireNativePorts().contextAssembly.assemble({
      ...(previousContext ? { previousContext } : {}),
      run,
      turn,
      workspace,
      toolResults,
      signal,
    });
    const lifecycle = this.lifecycles.get(turn.id);
    if (!lifecycle) {
      throw new RuntimeKernelError(
        "turn_not_active",
        `Turn ${turn.id} has no lifecycle coordinator`,
      );
    }
    if (context.budgetSnapshot) {
      await lifecycle.updateContextBudget(context.budgetSnapshot);
    }
    if (context.usage) {
      await lifecycle.updateUsage(context.usage);
    }
    return context;
  }

  private async maybeAutomaticallyCompact(
    prepared: PreparedTurn,
    context: Awaited<ReturnType<ContextAssemblyPort["assemble"]>>,
  ): Promise<void> {
    const budget = context.budgetSnapshot;
    if (
      !budget ||
      budget.utilizationPercent < budget.automaticCompactionThresholdPercent ||
      budget.tokensUsed < (this.nextCompactionAt.get(prepared.turn.id) ?? 1)
    ) {
      return;
    }
    // The prefix cannot shrink through historical tool excerpts. Manual
    // requests and the provider's single overflow recovery still run directly.
    const fixed = (budget.systemTokens ?? 0) + (budget.toolDefinitionTokens ?? 0) + (budget.skillTokens ?? 0);
    if (fixed >= budget.effectiveInputBudget) return;
    await this.runCompaction(prepared, context, "automatic");
  }

  private deferCompaction(
    turnId: string,
    budget: { tokensUsed: number; effectiveInputBudget: number },
    reduced: boolean,
  ): void {
    // Limit repeated attempts above the warning threshold. Reconsider on
    // crossing the input budget even if a small turn has barely grown.
    const { tokensUsed, effectiveInputBudget } = budget;
    const growth = Math.ceil(effectiveInputBudget * (reduced ? 0.01 : 0.025));
    const next = tokensUsed + Math.max(1, Math.min(2_048, growth));
    this.nextCompactionAt.set(turnId,
      tokensUsed < effectiveInputBudget ? Math.min(next, effectiveInputBudget) : next);
  }

  private async runCompaction(
    prepared: PreparedTurn,
    context: Awaited<ReturnType<ContextAssemblyPort["assemble"]>>,
    mode: ContextCompactionMode,
    overflow = false,
  ): Promise<boolean> {
    const existing = this.compactions.get(prepared.turn.id);
    if (existing) return existing;
    const operation = this.compactPreparedTurn(prepared, context, mode, overflow);
    this.compactions.set(prepared.turn.id, operation);
    try {
      return await operation;
    } finally {
      this.compactions.delete(prepared.turn.id);
    }
  }

  private async compactPreparedTurn(
    prepared: PreparedTurn,
    context: Awaited<ReturnType<ContextAssemblyPort["assemble"]>>,
    mode: ContextCompactionMode,
    overflow = false,
  ): Promise<boolean> {
    const compaction = this.dependencies.contextCompaction;
    if (!compaction) {
      throw new RuntimeKernelError(
        "context_compaction_unsupported",
        "The active runtime does not support context compaction",
      );
    }
    const suffix = `${mode}_${crypto.randomUUID()}`;
    const itemId = ItemIdSchema.parse(`itm_context_compaction_${suffix}`);
    const compactionId = `cmp_${suffix}`;
    const base = {
      compactionId,
      itemId,
      mode,
      phase: "compacting" as const,
      preservedContextReference: null,
      summary: null,
      error: null,
    };
    await prepared.lifecycle.requestContextCompaction(base);
    try {
      const result = await compaction.compact({
        run: prepared.run,
        turn: prepared.turn,
        context,
        mode,
        overflow,
        signal: prepared.executionSignal,
      });
      if (result && "unchanged" in result) {
        await prepared.lifecycle.settleContextCompaction({
          ...base,
          phase: "compacted",
          preservedContextReference: result.preservedContextReference,
          summary: result.summary,
        });
        return false;
      }
      const before = context.budgetSnapshot;
      const after = result?.context.budgetSnapshot;
      if (
        !result ||
        (before?.measurementSource === "estimate" &&
          (!after || after.tokensUsed >= before.tokensUsed))
      ) {
        if (before) this.deferCompaction(prepared.turn.id, before, false);
        await prepared.lifecycle.settleContextCompaction({
          ...base,
          phase: "failed",
          error: "Compaction could not recover enough space while preserving required evidence.",
        });
        return false;
      }
      if (after) await prepared.lifecycle.updateContextBudget(after);
      await prepared.lifecycle.settleContextCompaction({
        ...base,
        phase: "compacted",
        preservedContextReference: result.preservedContextReference,
        summary: result.summary,
      });
      this.activeContexts.set(prepared.turn.id, result.context);
      if (after) this.deferCompaction(prepared.turn.id, after, true);
      return true;
    } catch (error) {
      await prepared.lifecycle.settleContextCompaction({
        ...base,
        phase: "failed",
        error:
          error instanceof Error ? error.message : "Context compaction failed",
      });
      throw error;
    }
  }

  /** Keep this kernel continuation and its prepared resources alive until the real worker drains. */
  private async awaitGuardedQuiescence(turnId: Turn["id"]): Promise<void> {
    const worker = this.dependencies.worker;
    if (!worker?.awaitQuiescence) {
      throw new RuntimeKernelError("worker_failed", "Captured worker has no physical quiescence port");
    }
    while (!(await worker.awaitQuiescence({ turnId, timeoutMs: 500 }))) {
      // A backend may return false immediately; yield without abandoning settlement ownership.
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }

  private async interruptPreparedTurn(
    prepared: PreparedTurn,
    reason: string,
    resumeWorkspaceQuiescent: boolean,
  ): Promise<void> {
    if (this.dependencies.worker?.executionCapability === "guarded_mutation" && !resumeWorkspaceQuiescent) {
      await this.awaitGuardedQuiescence(prepared.turn.id);
      resumeWorkspaceQuiescent = true;
    }
    try {
      await this.settleArtifacts(
        prepared.turn.id,
        prepared.lifecycle,
        prepared.artifacts,
        true,
        resumeWorkspaceQuiescent,
        resumeWorkspaceQuiescent ? undefined : "worker_not_quiescent",
      );
      if (prepared.executionSignal.reason instanceof WorkerAuthorityLost) {
        await this.recoverFailedTurn(prepared.lifecycle, prepared.executionSignal.reason);
      } else {
        await prepared.lifecycle.interrupt(reason);
      }
    } finally {
      this.approvalCoordinators.delete(prepared.turn.id);
    }
  }

  private assertTurnIdentity(run: Run, turn: Turn): void {
    if (turn.runId !== run.id || turn.threadId !== run.threadId) {
      throw new RuntimeKernelError(
        "invalid_turn_identity",
        `Turn ${turn.id} does not belong to run ${run.id}`,
      );
    }
  }

  private async requireWorkspace(run: Run): Promise<WorkspaceManifest> {
    if (!this.workspaces) throw new RuntimeKernelError("workspace_not_found", "Repository execution requires a workspace owner.");
    const workspace = await this.workspaces.loadExecutableManifest(run.id);
    this.assertWorkspaceIdentity(run, workspace);
    return workspace;
  }

  private createArtifactSettlement(run: Run, turn: Turn, workspace: WorkspaceManifest) {
    if (!this.dependencies.gitSnapshots || !this.dependencies.turnArtifacts) {
      throw new RuntimeKernelError("turn_artifact_settlement_failed", "Repository execution requires Git and artifact owners.");
    }
    return new TurnArtifactSettlementCoordinator({
      git: this.dependencies.gitSnapshots, artifacts: this.dependencies.turnArtifacts,
      clock: this.clock, run, turn, workspace,
    });
  }

  private assertWorkspaceIdentity(
    run: Run,
    workspace: WorkspaceManifest,
  ): void {
    if (workspace.workspaceId !== run.workspaceId) {
      throw new RuntimeKernelError(
        "invalid_turn_identity",
        `Run ${run.id} workspace does not match durable manifest truth`,
      );
    }
  }

  private assertTurnAvailable(turn: Turn): void {
    if (this.lifecycles.has(turn.id)) {
      throw new RuntimeKernelError(
        "turn_already_owned",
        `Turn ${turn.id} already has a lifecycle coordinator`,
      );
    }
  }

  private createLifecycle(
    run: Run,
    turn: Turn,
    runAttemptId: StartTurnInput["runAttemptId"],
    input: StartTurnInput,
  ): RuntimeLifecycleCoordinator {
    const lifecycle = this.instantiateLifecycle(run, turn, runAttemptId, input);
    this.lifecycles.set(turn.id, lifecycle);
    return lifecycle;
  }

  private instantiateLifecycle(
    run: Run,
    turn: Turn,
    runAttemptId: StartTurnInput["runAttemptId"],
    input: StartTurnInput,
  ): RuntimeLifecycleCoordinator {
    this.assertTurnAvailable(turn);
    return new RuntimeLifecycleCoordinator({
      sink: this.dependencies.lifecycleEvents,
      producerId: this.dependencies.producerId,
      executionCapability: run.executionCapability,
      clock: this.clock,
      threadId: run.threadId,
      workspaceId: run.workspaceId,
      turnId: turn.id,
      runAttemptId,
      initialSequence: turn.lastEventSequence,
      revisionOfTurnId: turn.parentTurnId ?? undefined,
      continuationOfTurnId: input.continuationOfTurnId,
      originalPromptId: input.originalPromptId,
    });
  }

  private async recoverFailedTurn(
    lifecycle: RuntimeLifecycleCoordinator,
    error: unknown,
    stopRequested = false,
  ): Promise<void> {
    try {
      await lifecycle.fail(toProtocolError(error), stopRequested);
    } catch (settlementError) {
      if (settlementError instanceof RuntimeLifecycleSettlementError) {
        throw settlementError;
      }
      throw new RuntimeLifecycleSettlementError("failed", settlementError);
    }
  }

  private async settleWorkspace(prepared: PreparedTurn): Promise<void> {
    const { turn, lifecycle, artifacts, executionSignal, delegated } = prepared;
    executionSignal.throwIfAborted();
    if (this.dependencies.worker?.executionCapability === "guarded_mutation") {
      await this.awaitGuardedQuiescence(turn.id);
      executionSignal.throwIfAborted();
    }
    await this.settleArtifacts(turn.id, lifecycle, artifacts);
    executionSignal.throwIfAborted();
    if (delegated) await delegated.requireQuiescence();
  }

  private async settleArtifacts(
    turnId: Turn["id"],
    lifecycle: RuntimeLifecycleCoordinator,
    coordinator: TurnArtifactSettlementCoordinator | null,
    interruptedSettlement = false,
    preserveWorkspaceProgress = false,
    resumeUnavailableReason?: ResumeWorkspaceUnavailableReason,
  ): Promise<TurnArtifactSettlementResult> {
    if (!coordinator) return {};
    if (resumeUnavailableReason === "worker_not_quiescent") {
      if (!this.unsafeWorkspaces.has(turnId)) {
        await lifecycle.markWorkspaceSnapshotUnavailable("worker_not_quiescent");
        this.unsafeWorkspaces.add(turnId);
      }
      return { resumeUnavailableReason };
    }
    const existing = this.artifactSettlementEmissions.get(turnId);
    if (existing) return await existing;
    const settlement = this.settleArtifactsNow(
      lifecycle,
      coordinator,
      interruptedSettlement,
      preserveWorkspaceProgress,
      resumeUnavailableReason,
    );
    this.artifactSettlementEmissions.set(turnId, settlement);
    return await settlement;
  }

  private async settleArtifactsNow(
    lifecycle: RuntimeLifecycleCoordinator,
    coordinator: TurnArtifactSettlementCoordinator,
    interruptedSettlement: boolean,
    preserveWorkspaceProgress: boolean,
    resumeUnavailableReason?: ResumeWorkspaceUnavailableReason,
  ): Promise<TurnArtifactSettlementResult> {
    try {
      const settlement = await coordinator.settle({
        interrupted: interruptedSettlement,
        preserveWorkspaceProgress,
        resumeUnavailableReason,
      });
      if (!settlement.terminalSnapshot) {
        await lifecycle.markWorkspaceSnapshotUnavailable(
          settlement.resumeUnavailableReason ?? "snapshot_unavailable",
        );
        return settlement;
      }
      if (settlement.resumeWorkspaceArtifact) {
        await lifecycle.createTurnArtifact(settlement.resumeWorkspaceArtifact);
      }
      await lifecycle.captureWorkspaceSnapshot({
        snapshot: settlement.terminalSnapshot,
        ...(settlement.terminalSnapshotArtifact !== undefined
          ? { artifact: settlement.terminalSnapshotArtifact }
          : {}),
      });
      if (settlement.turnDiff) {
        await lifecycle.updateTurnDiff(settlement.turnDiff);
      }
      if (settlement.turnDiffArtifact) {
        await lifecycle.createTurnArtifact(settlement.turnDiffArtifact);
      }
      return settlement;
    } catch (error) {
      throw new RuntimeKernelError(
        "turn_artifact_settlement_failed",
        "Turn artifacts could not be settled before the terminal event",
        error,
      );
    }
  }
}

function isTurnCancelled(error: unknown): error is RuntimeKernelError {
  return error instanceof RuntimeKernelError && error.code === "turn_cancelled";
}

function isArtifactSettlementError(error: unknown): boolean {
  return (
    error instanceof RuntimeKernelError &&
    error.code === "turn_artifact_settlement_failed"
  );
}

function cancellationReason(signal: AbortSignal): string | null {
  const reason = signal.reason;
  if (reason instanceof Error && reason.message.trim()) {
    return reason.message;
  }
  if (typeof reason === "string" && reason.trim()) {
    return reason;
  }
  return null;
}

const CANCELLATION_SETTLEMENT_TIMEOUT_MS = 2_000;

async function withBoundedCancellationSettlement<T>(
  operation: Promise<T>,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeout = setTimeout(
          () =>
            reject(
              new RuntimeKernelError(
                "turn_cancelled",
                "Backend cancellation settlement timed out",
              ),
            ),
          CANCELLATION_SETTLEMENT_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

type ProviderStepItemId = Extract<
  Awaited<ReturnType<ProviderPort["generateNext"]>>,
  { kind: "complete" }
>["itemId"];

// A transient transport failure, output limit or generic 400 is not evidence
// that the provider rejected the input for exceeding its context window.
function isContextOverflow(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    if (current instanceof RuntimeKernelError) {
      if (current.code !== "provider_failed") return false;
      current = current.causeError;
      continue;
    }
    if (
      "code" in current &&
      (current.code === "context_length_exceeded" ||
        current.code === "context_window_exceeded" ||
        current.code === "context_overflow")
    ) return true;
    if (
      current instanceof Error &&
      /\b(context_length_exceeded|maximum context length (?:is|exceeded)|prompt is too long|context window exceeded|input (?:token count )?exceeds (?:the )?(?:context window|maximum number of tokens))\b/iu.test(current.message)
    ) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}
