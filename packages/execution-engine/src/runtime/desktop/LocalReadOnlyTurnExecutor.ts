import type {
  LocalTurnExecutionCapability,
  LocalCapturedExecutionPorts,
  LocalQuiescentWorker,
} from "./LocalTurnExecutionCapability.js";
import { prepareLocalCapturedExecution } from "./LocalCapturedExecution.js";
import { LocalTurnPreparationFailure } from "./LocalTurnPreparationFailure.js";
import { captureLocalTurnInputMessage } from "./LocalTurnInputMessage.js";
import type { RuntimeExecutionService } from "../types.js";
import type { NativeProviderToolTracker } from "../engine/KernelAgenticProvider.js";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import {
  LifecycleEventSchema,
  TurnDiffPayloadSchema,
} from "@repo/platform-protocol";
import {
  createLocalTurnAdmission,
  type LocalTurnAdmissionInput,
} from "./LocalTurnAdmission.js";
import {
  RuntimeKernel,
  RuntimeKernelError,
  WorkerAuthorityLost,
  RuntimeLifecycleCoordinator,
  RuntimeLifecycleSettlementError,
  toProtocolError,
  type RuntimeKernelDependencies,
  type StartTurnInput,
  type StartTurnResult,
  type WorkerProtocolPort,
  type ToolAuthorizationPort,
} from "@repo/runtime-kernel";
import { LocalReadOnlyExecutionService } from "./LocalReadOnlyExecutionService.js";
import { LocalReadOnlyToolWorker, type LocalDelegationOperation } from "./LocalReadOnlyToolWorker.js";

export type LocalTurnAttemptIdentity = {
  readonly workspaceId: StartTurnInput["run"]["workspaceId"];
  readonly threadId: StartTurnInput["run"]["threadId"];
  readonly runId: StartTurnInput["run"]["id"];
  readonly turnId: StartTurnInput["turn"]["id"];
  readonly runAttemptId: StartTurnInput["runAttemptId"];
};

/** Private admitted input only; its target comes exclusively from the held attempt. */
export type LocalTurnAttemptInput = Omit<
  Parameters<RuntimeKernel["acceptThreadInput"]>[0],
  "turnId"
>;

type KernelPorts = Omit<
  RuntimeKernelDependencies,
  "worker" | "artifactCapture" | "lifecycleEvents" | "producerId"
> & { readonly toolTracker?: NativeProviderToolTracker; readonly delegate?: LocalDelegationOperation };

/** One kernel handle per canonical admission; admission persistence stays with the host. */
export class LocalTurnExecutor<
  TBinding extends LocalReadOnlyWorkspaceBinding =
    LocalReadOnlyWorkspaceBinding,
> {
  private readonly capability: LocalTurnExecutionCapability<TBinding>;
  private readonly toolAuthorization: ToolAuthorizationPort | undefined;
  private readonly turns = new Map<
    string,
    {
      readonly kernel: Promise<RuntimeKernel>;
      readonly result: Promise<StartTurnResult>;
      readonly identity: LocalTurnAttemptIdentity;
      finished: boolean;
      readonly isStopped: () => boolean;
      readonly isTerminal: () => boolean;
      readonly terminalStatus: () => ReturnType<
        RuntimeKernel["getTurnTerminalStatus"]
      >;
      readonly controller: AbortController;
      readonly awaitQuiescence: (timeoutMs: number) => Promise<boolean>;
      readonly hasPreparationResourceProof: () => boolean;
    }
  >();

  constructor(
    private readonly options: {
      readonly capability?: LocalTurnExecutionCapability<TBinding>;
      /** Captured workers and the kernel must receive this same policy owner. */
      readonly toolAuthorization?: ToolAuthorizationPort;
      readonly bindWorkspace: (
        admission: TurnAdmission,
        signal: AbortSignal,
      ) => Promise<TBinding>;
      readonly createReadExecutionService?: (
        admission: TurnAdmission,
        binding: TBinding,
        signal: AbortSignal,
      ) => RuntimeExecutionService | Promise<RuntimeExecutionService>;
      /** Actual read-only factory proof for a settled preflight that never
       * returned kernel ports. Worker absence alone never permits release. */
      readonly awaitPreparationQuiescence?: (
        attempt: LocalTurnAttemptIdentity,
      ) => Promise<boolean>;
      /** Only the original host binder can attest an unused captured preparation. */
      readonly proveUninvokedCapturedPreparation?: (
        admission: TurnAdmission,
        bound: TBinding | undefined,
        cause: unknown,
      ) => LocalTurnPreparationFailure;
      readonly lifecycleEvents: RuntimeKernelDependencies["lifecycleEvents"];
      readonly producerId: string;
      readonly createKernelPorts: (
        admission: TurnAdmission,
        binding: TBinding,
        signal: AbortSignal,
        execution?: LocalCapturedExecutionPorts,
      ) => Promise<KernelPorts>;
    },
  ) {
    this.capability = options.capability
      ? Object.freeze({ ...options.capability })
      : { artifactCapture: "omitted_read_only" };
    this.toolAuthorization = options.toolAuthorization;
    if (this.capability.artifactCapture === "required" && !this.toolAuthorization?.authorize) {
      throw new RuntimeKernelError(
        "tool_policy_denied",
        "Captured execution requires its canonical tool authorization owner",
      );
    }
  }

  createAdmission(input: LocalTurnAdmissionInput): TurnAdmission {
    return createLocalTurnAdmission(
      input,
      this.capability.artifactCapture === "required" ? "auto_edit" : "ask",
    );
  }

  execute(admission: TurnAdmission): Promise<StartTurnResult> {
    const existing = this.turns.get(admission.turn.id);
    if (existing) {
      if (
        existing.identity.runId !== admission.run.id ||
        existing.identity.runAttemptId !== admission.runAttemptId ||
        existing.identity.threadId !== admission.run.threadId ||
        existing.identity.workspaceId !== admission.run.workspaceId
      ) {
        return Promise.reject(
          new RuntimeKernelError(
            "invalid_turn_identity",
            "Turn is owned by another attempt",
          ),
        );
      }
      return existing.result;
    }
    const identity: LocalTurnAttemptIdentity = {
      workspaceId: admission.run.workspaceId,
      threadId: admission.run.threadId,
      runId: admission.run.id,
      turnId: admission.turn.id,
      runAttemptId: admission.runAttemptId,
    };
    const controller = new AbortController();
    // Stop and revocation race on one controller. Its first reason survives
    // provider cancellation wrappers, quiescence and later Stop requests.
    const listeners = new AbortController();
    const watched = new Set<AbortSignal>();
    const watchAuthority = (source: AbortSignal) => {
      if (watched.has(source)) return;
      watched.add(source);
      const revoke = () => controller.abort(new WorkerAuthorityLost());
      if (source.aborted) revoke();
      else source.addEventListener("abort", revoke, { once: true, signal: listeners.signal });
    };
    let capturedConstructionInvoked = false;
    let workspaceBinding: TBinding | undefined;
    let workerOwner: WorkerProtocolPort | undefined;
    let preparationFailure: LocalTurnPreparationFailure | undefined;
    let preflightSignal: AbortSignal = controller.signal;
    let kernelOwner: RuntimeKernel | undefined;
    let preflightStatus: ReturnType<RuntimeKernel["getTurnTerminalStatus"]> =
      null;
    const kernel = Promise.resolve()
      .then(async () => {
        const binding = await this.options.bindWorkspace(
          admission,
          controller.signal,
        );
        workspaceBinding = binding;
        watchAuthority(binding.signal);
        await binding.assertCurrent();
        if (binding.workspace.workspaceId !== admission.run.workspaceId) {
          throw new RuntimeKernelError(
            "invalid_turn_identity",
            "Grant does not match the admitted workspace",
          );
        }
        const executionSignal = controller.signal;
        executionSignal.throwIfAborted();
        const capability = this.capability;
        let capturedPorts: LocalCapturedExecutionPorts | undefined;
        if (capability.artifactCapture === "required") {
          const toolAuthorization = this.toolAuthorization;
          if (!toolAuthorization?.authorize) throw new RuntimeKernelError(
            "tool_policy_denied", "Captured execution requires its canonical tool authorization owner",
          );
          try {
            capturedConstructionInvoked = true;
            capturedPorts = await capability.createExecutionPorts(
              admission,
              binding,
              executionSignal,
              toolAuthorization,
              undefined,
              watchAuthority,
            );
          } catch (error) {
            if (
              error instanceof LocalTurnPreparationFailure &&
              error.matchesAttempt(identity)
            ) {
              preparationFailure = error;
            }
            throw error;
          }
        }
        if (capturedPorts?.mutationLease?.signal) watchAuthority(capturedPorts.mutationLease.signal);
        const captured =
          capability.artifactCapture === "required"
            ? await prepareLocalCapturedExecution(
                admission,
                binding,
                capturedPorts!,
              )
            : undefined;
        if (captured) workerOwner = captured.worker;
        const executionService = captured
          ? undefined
          : this.options.createReadExecutionService
            ? await this.options.createReadExecutionService(
                admission,
                binding,
                executionSignal,
              )
            : new LocalReadOnlyExecutionService({ binding });
        const { toolTracker, delegate, ...ports } = await this.options.createKernelPorts(
          admission,
          binding,
          executionSignal,
          capturedPorts && captured
            ? { ...capturedPorts, tools: captured.tools }
            : undefined,
        );
        if (
          captured &&
          (ports.toolAuthorization !== this.toolAuthorization ||
            !ports.approvals?.waitForDecision)
        ) {
          throw new RuntimeKernelError(
            "tool_policy_denied",
            "Captured execution requires canonical permission and approval ports",
          );
        }
        workerOwner = captured
          ? trackCapturedWorker(captured.worker, toolTracker)
          : new LocalReadOnlyToolWorker(
              executionService!,
              admission.run.threadId,
              toolTracker,
              ports.folderReadScope ? { scope: ports.folderReadScope, root: binding.filesystemRoot } : undefined,
              delegate,
            );
        const kernelSignal = ports.signal
          ? AbortSignal.any([executionSignal, ports.signal])
          : executionSignal;
        preflightSignal = kernelSignal;
        kernelOwner = new RuntimeKernel({
          ...ports,
          ...(captured
            ? {
                gitSnapshots: captured.gitSnapshots,
                turnArtifacts: captured.turnArtifacts,
              }
            : {}),
          lifecycleEvents: this.options.lifecycleEvents,
          producerId: this.options.producerId,
          artifactCapture: captured ? "required" : "omitted_read_only",
          signal: kernelSignal,
          worker: workerOwner,
        });
        return kernelOwner;
      })
      .catch(async (error: unknown) => {
        if (this.capability.artifactCapture === "required" && workerOwner) {
          if (!workerOwner.awaitQuiescence) throw new RuntimeKernelError("worker_failed", "Captured worker has no quiescence port");
          while (!(await workerOwner.awaitQuiescence({ turnId: admission.turn.id, timeoutMs: 500 }))) {
            await new Promise<void>((resolve) => setTimeout(resolve, 50));
          }
        }
        // Preflight is runtime work too. Reuse the canonical lifecycle owner, never a transport status write.
        const lifecycle = new RuntimeLifecycleCoordinator({
          sink: this.options.lifecycleEvents,
          producerId: this.options.producerId,
          clock: { now: () => new Date().toISOString() },
          threadId: admission.run.threadId,
          workspaceId: admission.run.workspaceId,
          turnId: admission.turn.id,
          runAttemptId: admission.runAttemptId,
          initialSequence: admission.turn.lastEventSequence,
          executionCapability: admission.run.executionCapability,
        });
        await lifecycle.start();
        const stopped = preflightSignal;
        if (stopped.reason instanceof WorkerAuthorityLost) {
          await lifecycle.fail(toProtocolError(stopped.reason));
        } else if (stopped.aborted) {
          const reason =
            stopped.reason instanceof Error
              ? stopped.reason.message
              : "Local execution interrupted";
          await lifecycle.interrupt(reason);
        } else {
          await lifecycle.fail(toProtocolError(error));
        }
        preflightStatus = lifecycle.terminalStatus;
        if (this.capability.artifactCapture === "required" && !capturedConstructionInvoked) {
          try {
            const proof = this.options.proveUninvokedCapturedPreparation?.(admission, workspaceBinding, error);
            if (proof instanceof LocalTurnPreparationFailure && proof.matchesAttempt(identity))
              preparationFailure = proof;
          } catch {
            // A failed attestation leaves resource ownership with this attempt.
          }
        }
        if (stopped.reason instanceof WorkerAuthorityLost) throw stopped.reason;
        throw error;
      });
    const result = kernel
      .then((owner) => owner.startTurn(admission))
      .finally(() => {
        listeners.abort();
        const owned = this.turns.get(admission.turn.id);
        if (owned) owned.finished = true;
      });
    this.turns.set(admission.turn.id, {
      kernel,
      result,
      finished: false,
      isStopped: () => preflightSignal.aborted,
      controller,
      hasPreparationResourceProof: () => preparationFailure !== undefined,
      awaitQuiescence: (timeoutMs) =>
        workerOwner
          ? workerOwner.awaitQuiescence?.({
              turnId: admission.turn.id,
              timeoutMs,
            }) ?? Promise.resolve(false)
          : preparationFailure
            ? preparationFailure.awaitQuiescence({ turnId: admission.turn.id, timeoutMs })
            : this.capability.artifactCapture === "omitted_read_only" &&
                this.turns.get(admission.turn.id)?.finished === true &&
                this.options.awaitPreparationQuiescence
              ? this.options.awaitPreparationQuiescence({
                  workspaceId: admission.run.workspaceId,
                  threadId: admission.run.threadId,
                  runId: admission.run.id,
                  turnId: admission.turn.id,
                  runAttemptId: admission.runAttemptId,
                })
              : Promise.resolve(false),
      isTerminal: () =>
        (kernelOwner?.getTurnTerminalStatus(admission.turn.id) ??
          preflightStatus) !== null,
      terminalStatus: () =>
        kernelOwner?.getTurnTerminalStatus(admission.turn.id) ??
        preflightStatus,
      identity,
    });
    return result;
  }

  /** Private admitted input port: the host must first durably own this exact input.
   * Acceptance/application and the terminal race remain on the same kernel. */
  async acceptThreadInputAttempt(
    identity: LocalTurnAttemptIdentity,
    input: LocalTurnAttemptInput,
  ): Promise<number> {
    const expected = { ...identity };
    const accepted = {
      ...input.accepted,
      message: captureLocalTurnInputMessage(input.accepted.message),
    };
    const clientInputId = input.clientInputId;
    const transcriptMessageId = input.transcriptMessageId;
    const owned = this.turns.get(expected.turnId);
    if (!owned) throw new RuntimeKernelError(
      "turn_not_active", "Attempt is not owned by this executor",
    );
    const assertCurrent = () => {
      if (this.turns.get(expected.turnId) !== owned ||
          (Object.keys(owned.identity) as Array<keyof LocalTurnAttemptIdentity>).some(
            (key) => owned.identity[key] !== expected[key],
          ) || owned.finished || owned.isStopped() || owned.isTerminal()) {
        throw new RuntimeKernelError(
          "turn_not_active", "Attempt is no longer accepting input",
        );
      }
    };
    assertCurrent();
    const kernel = await owned.kernel;
    assertCurrent();
    if (!kernel.isTurnReady(expected.turnId)) throw new RuntimeKernelError(
      "turn_not_active", "Attempt has no ready model input owner",
    );
    return kernel.acceptThreadInput({
      turnId: expected.turnId, accepted, clientInputId, transcriptMessageId,
    });
  }

  async interrupt(
    turnId: StartTurnInput["turn"]["id"],
    reason: string,
  ): Promise<void> {
    const owned = this.turns.get(turnId);
    if (!owned)
      throw new RuntimeKernelError(
        "turn_not_active",
        "Turn is not owned by this executor",
      );
    await this.interruptAttempt(owned.identity, reason);
  }

  /** Synchronous tuple check precedes any wait or kernel command. Terminal retries queue nothing. */
  async interruptAttempt(
    identity: LocalTurnAttemptIdentity,
    reason: string,
  ): Promise<"interrupted" | "already_settled"> {
    const owned = this.turns.get(identity.turnId);
    if (
      !owned ||
      Object.keys(owned.identity).some(
        (key) =>
          owned.identity[key as keyof LocalTurnAttemptIdentity] !==
          identity[key as keyof LocalTurnAttemptIdentity],
      )
    ) {
      throw new RuntimeKernelError(
        "turn_not_active",
        "Attempt is not owned by this executor",
      );
    }
    if (owned.isTerminal()) return "already_settled";
    if (owned.finished)
      throw new RuntimeKernelError(
        "turn_not_active",
        "Execution stopped without durable terminal settlement",
      );
    owned.controller.abort(new DOMException(reason, "AbortError"));
    let kernel: RuntimeKernel;
    try {
      kernel = await owned.kernel;
    } catch (error) {
      if (owned.isTerminal())
        return owned.terminalStatus() === "interrupted"
          ? "interrupted"
          : "already_settled";
      throw error;
    }
    if (owned.isTerminal()) return "already_settled";
    if (owned.finished)
      throw new RuntimeKernelError(
        "turn_not_active",
        "Execution stopped without durable terminal settlement",
      );
    if (kernel.isTurnReady(identity.turnId)) {
      await kernel.interruptTurn(identity.turnId, reason);
    } else {
      kernel.requestInterruptBeforeStart(identity.turnId, reason);
      try {
        await owned.result;
      } catch (error) {
        // Execution errors remain on execute(); persistence/settlement loss must reach Stop too.
        if (
          error instanceof RuntimeLifecycleSettlementError ||
          !owned.isTerminal()
        )
          throw error;
      }
    }
    if (!owned.isTerminal())
      throw new RuntimeKernelError(
        "turn_not_active",
        "Stop has no durable terminal settlement",
      );
    return owned.terminalStatus() === "interrupted"
      ? "interrupted"
      : "already_settled";
  }

  /** The host must retain the binding/lease resources until this confirms real worker closure. */
  async awaitQuiescence(
    turnId: StartTurnInput["turn"]["id"],
    timeoutMs: number,
  ): Promise<boolean> {
    const owned = this.turns.get(turnId);
    return owned ? owned.awaitQuiescence(timeoutMs) : false;
  }

  /** Explicit original acquisition-failure disposition. It is not release proof;
   * callers may use it only after awaitResourceRelease positively settles. */
  hasPreparationResourceProof(turnId: StartTurnInput["turn"]["id"]): boolean {
    return this.turns.get(turnId)?.hasPreparationResourceProof() === true;
  }

  /**
   * Only a positive result permits the host to close this attempt's binding/fence.
   * False (including preflight without a known worker or owner receipt) requires
   * retaining the same executor and quarantining its binding, never a fresh lease.
   */
  async awaitResourceRelease(
    turnId: StartTurnInput["turn"]["id"],
  ): Promise<boolean> {
    const owned = this.turns.get(turnId);
    if (!owned) return false;
    try {
      // Execution can reject after a durable failed/interrupted terminal, or after
      // a terminal append committed but its acknowledgement was lost.
      await owned.result.catch(() => undefined);
      if (!owned.finished || !(await owned.awaitQuiescence(500))) return false;
      if (
        !(await this.hasDurableSettlement(
          owned.identity,
          !owned.hasPreparationResourceProof(),
        ))
      ) return false;
      return await owned.awaitQuiescence(500);
    } catch {
      // Unreadable settlement or unknown physical closure is not release proof.
      return false;
    }
  }

  readonly readWorkerApproval = async (scope: import("@repo/platform-protocol").WorkerApprovalScope) =>
    (await this.requireKernel(scope.turnId)).readWorkerApproval(scope);

  readonly resolveApproval: RuntimeKernel["resolveApproval"] = async (
    turnId,
    approvalId,
    resolution,
  ) => {
    const kernel = await this.requireKernel(turnId);
    await kernel.resolveApproval(turnId, approvalId, resolution);
  };

  readonly respondUserInput: RuntimeKernel["respondUserInput"] = async (input) => {
    const kernel = await this.requireKernel(input.turnId);
    await kernel.respondUserInput(input);
  };

  private requireKernel(turnId: string): Promise<RuntimeKernel> {
    const owned = this.turns.get(turnId);
    if (!owned)
      throw new RuntimeKernelError(
        "turn_not_active",
        "Turn is not owned by this executor",
      );
    return owned.kernel;
  }

  private async hasDurableSettlement(
    identity: LocalTurnAttemptIdentity,
    allowCompleted = true,
  ): Promise<boolean> {
    let afterSequence: number | null = null;
    let sequence = 0;
    let terminal: "completed" | "failed" | "interrupted" | null = null;
    let captured = this.capability.artifactCapture === "omitted_read_only";
    do {
      const page = await this.options.lifecycleEvents.replay({
        turnId: identity.turnId,
        afterSequence,
        limit: 1000,
      });
      for (const event of page.events) {
        if (
          terminal ||
          event.turnId !== identity.turnId ||
          event.threadId !== identity.threadId ||
          event.runAttemptId !== identity.runAttemptId ||
          event.producer.id !== this.options.producerId ||
          event.sequence !== sequence + 1
        ) {
          return false;
        }
        sequence = event.sequence;
        if (event.type === "turn.diff_updated") {
          // The canonical kernel emits this only after both immutable artifact
          // writes settle. Replay recovers that receipt without recapturing.
          const diff = TurnDiffPayloadSchema.safeParse(event.payload.diff);
          if (
            !diff.success ||
            diff.data.turnId !== identity.turnId ||
            diff.data.startSnapshot.phase !== "start" ||
            diff.data.terminalSnapshot.phase !== "terminal" ||
            diff.data.startSnapshot.snapshotKey !== identity.turnId ||
            diff.data.terminalSnapshot.snapshotKey !== identity.turnId
          ) {
            return false;
          }
          captured = true;
        }
        if (
          event.type === "workspace.snapshot_unavailable" &&
          this.capability.artifactCapture === "required"
        ) {
          captured = false;
        }
        if (
          event.type === "turn.completed" ||
          event.type === "turn.failed" ||
          event.type === "turn.interrupted"
        ) {
          if (!LifecycleEventSchema.safeParse(event).success) return false;
          terminal = event.payload.outcome.status;
        }
      }
      if (
        page.nextSequence !== null &&
        (page.events.length === 0 || page.nextSequence !== sequence)
      ) {
        return false;
      }
      afterSequence = page.nextSequence;
    } while (afterSequence !== null);
    // A failed/interrupted canonical terminal can truthfully retain unavailable
    // capture/error references. Completion alone requires successful capture.
    return (
      terminal !== null &&
      (terminal !== "completed" || (allowCompleted && captured))
    );
  }
}

/** Existing read-only consumers retain the same default capability and single executor implementation. */
export { LocalTurnExecutor as LocalReadOnlyTurnExecutor };

function trackCapturedWorker(
  worker: LocalQuiescentWorker,
  tracker?: NativeProviderToolTracker,
): LocalQuiescentWorker {
  if (!tracker) return worker;
  return {
    executionCapability: worker.executionCapability,
    leasedFileReads: worker.leasedFileReads,
    awaitQuiescence: (input) => worker.awaitQuiescence(input),
    executeTool: async (input) => {
      if (input.workerCheckout !== undefined) return worker.executeTool(input);
      tracker.recordToolStarted(input.toolCall);
      try {
        const result = await worker.executeTool(input);
        if (result.kind === "completed")
          tracker.recordToolCompleted(input.toolCall, {
            taskId: input.toolCall.toolCallId,
            status: "DONE",
            completedAt: new Date(),
            output: {
              content:
                typeof result.output.content === "string"
                  ? result.output.content
                  : JSON.stringify(result.output),
            },
          });
        else if (result.kind === "failed")
          tracker.recordToolFailed(
            input.toolCall,
            result.failure.message,
            result.disposition === "terminal",
          );
        return result;
      } catch (error) {
        tracker.recordToolFailed(
          input.toolCall,
          error instanceof Error ? error.message : "Captured tool failed",
          true,
        );
        throw error;
      }
    },
  };
}
