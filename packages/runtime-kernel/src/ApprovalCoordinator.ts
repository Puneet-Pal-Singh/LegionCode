import { WorkerApprovalReviewSchema, type WorkerApprovalReview, type WorkerApprovalScope } from "@repo/platform-protocol";
import { CanonicalApprovalDeadlinePort } from "./CanonicalApprovalDeadlinePort.js";
import { sameWorkerScope } from "./WorkerApproval.js";
import type {
  ApprovalRequestedPayload,
  ItemId,
  Run,
  RunAttemptId,
  Turn,
} from "@repo/platform-protocol";
import { RuntimeKernelError } from "./errors.js";
import type { ApprovalWaitPort } from "./ports.js";
import { RuntimeLifecycleCoordinator } from "./RuntimeLifecycleCoordinator.js";
import type { ApprovalResolution } from "./types.js";

export class WorkerApprovalWithdrawn extends Error {}

export class ApprovalCoordinator {
  private readonly pending = new Map<string, PendingApprovalResolution>();

  constructor(
    private readonly approvals: ApprovalWaitPort | undefined,
    private readonly lifecycle: RuntimeLifecycleCoordinator,
  ) {}

  readWorkerApproval(scope: WorkerApprovalScope): WorkerApprovalReview | undefined {
    const pending = this.pending.get(scope.approvalId);
    if (!pending?.review || !pending.published || pending.settlement || pending.signal?.aborted ||
        pending.childSignal?.aborted || this.lifecycle.isTerminalDecided ||
        !sameWorkerScope(scope, pending.review.scope)) return;
    return WorkerApprovalReviewSchema.parse(pending.review);
  }

  async requestAndWait(
    run: Run,
    runAttemptId: RunAttemptId,
    turn: Turn,
    parentItemId: ItemId,
    request: ApprovalRequestedPayload,
    signal?: AbortSignal,
    requestAlreadyCommitted = false,
    childSignal?: AbortSignal,
    review?: WorkerApprovalReview,
    invalidated?: AbortSignal,
  ): Promise<ApprovalResolution> {
    if (request.itemId === null || request.itemId === parentItemId) {
      throw new RuntimeKernelError(
        "invalid_approval_item",
        `Approval ${request.approvalId} requires a distinct approval item`,
      );
    }
    const pending = this.createPending(request, signal);
    pending.review = review;
    // The revision signal is never persisted. Both reads and decisions check
    // this fence, even while cancellation is waiting on lifecycle I/O.
    if (invalidated) childSignal = childSignal ? AbortSignal.any([childSignal, invalidated]) : invalidated;
    pending.childSignal = childSignal;
    // Private decisions arrive only through resolve(). Legacy polling can
    // consume reusable allowances and cannot prove an informed review.
    const waiter = review ? new CanonicalApprovalDeadlinePort() : this.approvals;
    const waitController = new AbortController();
    let withdrawn = false;
    const withdraw = () => {
      if (signal?.aborted || pending.settlement) return;
      // Reserve the same canonical decision as a user response. A parent stop
      // owns its own terminal settlement and must not race a second append.
      withdrawn = true;
      void this.settle(request.approvalId, pending, {
        decision: "cancelled", decidedBy: null, reason: invalidated?.aborted ? "Worker permissions changed" : "Worker stopped",
      }).then(
        resolution => pending.resolve({ status: "decided", resolution }),
        error => pending.resolve({ status: "failed", error }),
      );
    };
    const waitSignal = signal
      ? AbortSignal.any([signal, waitController.signal])
      : waitController.signal;
    try {
      if (!requestAlreadyCommitted) await this.lifecycle.requestApproval(
        parentItemId,
        request.approvalId,
        request.itemId,
        {
          question: request.question,
          options: request.options,
          metadata: request.metadata,
        },
      );
      pending.published = true;
      childSignal?.addEventListener("abort", withdraw, { once: true });
      if (childSignal?.aborted) withdraw();
      const candidate = await raceApprovalResolution(
        [
          ...(waiter ? [waiter.waitForDecision({
            runId: run.id,
            runAttemptId,
            turnId: turn.id,
            request,
            signal: waitSignal,
          })] : []),
          pending.resolution.then((outcome) => {
            if (outcome.status === "failed") throw outcome.error;
            return outcome.resolution;
          }),
        ],
        waitSignal,
      );
      const resolution = await this.settle(
        request.approvalId,
        pending,
        candidate,
      );
      if (signal?.aborted) throw new RuntimeKernelError("turn_cancelled", "Turn stopped while approval settlement was committing");
      if (resolution.timedOut) {
        throw new RuntimeKernelError(
          "approval_timed_out",
          `Approval ${request.approvalId} timed out before a decision was recorded.`,
        );
      }
      if (resolution.decision === "cancelled") {
        if (withdrawn) throw new WorkerApprovalWithdrawn();
        throw new RuntimeKernelError(
          "turn_cancelled",
          `Approval ${request.approvalId} was cancelled by the user.`,
        );
      }
      if (resolution.decision === "denied") {
        throw new RuntimeKernelError(
          "approval_denied",
          "The user denied this action, so it was not executed. Do not repeat it or bypass the permission policy. Continue with permitted work, or explain what is blocked.",
        );
      }
      return resolution;
    } finally {
      childSignal?.removeEventListener("abort", withdraw);
      waitController.abort();
      this.pending.delete(request.approvalId);
    }
  }

  /**
   * Resolves an active approval through the same lifecycle coordinator as the
   * waiting tool loop. This is deliberately the only external entry point:
   * callers authorize the decision first, then RuntimeKernel appends
   * the single canonical approval.decided event and wakes the loop.
   */
  async resolve(
    approvalId: ApprovalRequestedPayload["approvalId"],
    resolution: ApprovalResolution,
  ): Promise<void> {
    const pending = this.pending.get(approvalId);
    if (!pending) {
      throw new RuntimeKernelError(
        "approval_not_active",
        `Approval ${approvalId} is not active in this runtime kernel`,
      );
    }
    if (pending.review) {
      if (!pending.published || pending.childSignal?.aborted || this.lifecycle.isTerminalDecided ||
          resolution.decidedBy !== pending.review.scope.userId || resolution.grantScope ||
          resolution.reason !== null || resolution.timedOut ||
          (resolution.decision === "approved" && resolution.workerReviewId !== pending.review.reviewId)) {
        throw new RuntimeKernelError("approval_not_active", "Active private review required");
      }
      resolution = { decision: resolution.decision, decidedBy: resolution.decidedBy, reason: null };
    } else if (resolution.workerReviewId !== undefined) {
      throw new RuntimeKernelError("approval_not_active", "Approval identity changed");
    }
    if (
      pending.settlement &&
      !sameResolution(pending.settlement.resolution, resolution)
    ) {
      throw new RuntimeKernelError(
        "approval_already_active",
        `Approval ${approvalId} already has a different decision`,
      );
    }
    try {
      const winner = await this.settle(approvalId, pending, resolution);
      pending.resolve({ status: "decided", resolution: winner });
    } catch (error) {
      // Wake the tool loop into kernel failure handling if canonical append fails.
      if (pending.settlement) pending.resolve({ status: "failed", error });
      throw error;
    }
  }

  /** After Stop fences fresh decisions, let any previously reserved winner
   * finish before the caller enters the observation transaction. */
  async waitForReservedSettlement(
    approvalId: ApprovalRequestedPayload["approvalId"],
  ): Promise<void> {
    await this.pending.get(approvalId)?.settlement?.completion;
  }

  /** Reserve the existing canonical winner while a targeted native withdrawal
   * commits through the same observation append transaction. No second append. */
  reserveNativeWithdrawal(approvalId: ApprovalRequestedPayload["approvalId"], stopped = false): {
    committed(): void;
    failed(error: unknown): void;
  } {
    const pending = this.pending.get(approvalId);
    // Stop may have drained the waiter before the exact native cancellation
    // arrives. The observation draft still verifies the canonical pending item.
    if (!pending && stopped) return { committed: () => undefined, failed: () => undefined };
    if (!pending || pending.settlement)
      throw new RuntimeKernelError("approval_resolution_conflict", "Approval withdrawal no longer owns an unresolved request");
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const completion = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
    void completion.catch(() => undefined);
    const resolution = Object.freeze({ decision: "cancelled" as const, decidedBy: null, reason: "Native request withdrawn" });
    pending.settlement = { resolution, completion };
    return {
      committed: () => { resolve(); pending.resolve({ status: "decided", resolution }); },
      failed: (error) => { reject(error); pending.resolve({ status: "failed", error }); },
    };
  }

  private createPending(
    request: ApprovalRequestedPayload,
    signal: AbortSignal | undefined,
  ): PendingApprovalResolution {
    const approvalId = request.approvalId;
    const existing = this.pending.get(approvalId);
    if (existing) {
      throw new RuntimeKernelError(
        "approval_already_active",
        `Approval ${approvalId} is already active in this runtime kernel`,
      );
    }
    let resolve!: (outcome: ApprovalOutcome) => void;
    const resolution = new Promise<ApprovalOutcome>((accept) => {
      resolve = accept;
    });
    const pending: PendingApprovalResolution = {
      resolution,
      resolve,
      request,
      signal,
      settlement: null,
    };
    this.pending.set(approvalId, pending);
    return pending;
  }

  private async settle(
    approvalId: ApprovalRequestedPayload["approvalId"],
    pending: PendingApprovalResolution,
    resolution: ApprovalResolution,
  ): Promise<ApprovalResolution> {
    if (pending.settlement) {
      await pending.settlement.completion;
      return pending.settlement.resolution;
    }
    if (pending.signal?.aborted) {
      throw new RuntimeKernelError(
        "turn_cancelled",
        "Turn stopped before the approval decision was reserved.",
      );
    }
    if (resolution.grantScope) {
      if (resolution.decision !== "approved" || resolution.timedOut) {
        throw new RuntimeKernelError(
          "invalid_approval_grant_scope",
          "A reusable approval scope requires an approved decision.",
        );
      }
      if (
        !pending.request.options.some(
          (option) => option.id === `allow_${resolution.grantScope}`,
        )
      ) {
        throw new RuntimeKernelError(
          "invalid_approval_grant_scope",
          "The approval request did not offer this permission scope.",
        );
      }
    }
    // Claim one immutable winner before lifecycle I/O or another decision can run.
    const winner = Object.freeze({ ...resolution });
    pending.settlement = {
      resolution: winner,
      completion: Promise.resolve().then(() =>
        this.lifecycle.decideApproval(
          approvalId,
          winner.timedOut ? "timed_out" : winner.decision,
          {
            decidedBy: winner.decidedBy,
            reason: winner.reason,
            ...(winner.decision === "approved" &&
            !winner.timedOut &&
            winner.grantScope
              ? { grantScope: winner.grantScope }
              : {}),
          },
        ),
      ),
    };
    await pending.settlement.completion;
    return winner;
  }
}

type ApprovalOutcome =
  | { readonly status: "decided"; readonly resolution: ApprovalResolution }
  | { readonly status: "failed"; readonly error: unknown };

interface PendingApprovalResolution {
  published?: boolean;
  review?: WorkerApprovalReview;
  childSignal?: AbortSignal;
  readonly resolution: Promise<ApprovalOutcome>;
  readonly resolve: (outcome: ApprovalOutcome) => void;
  readonly request: ApprovalRequestedPayload;
  readonly signal: AbortSignal | undefined;
  settlement: {
    readonly resolution: ApprovalResolution;
    readonly completion: Promise<void>;
  } | null;
}

function sameResolution(
  left: ApprovalResolution,
  right: ApprovalResolution,
): boolean {
  return (
    left.decision === right.decision &&
    left.decidedBy === right.decidedBy &&
    left.reason === right.reason &&
    Boolean(left.timedOut) === Boolean(right.timedOut) &&
    left.grantScope === right.grantScope
  );
}

function raceApprovalResolution(
  resolutions: readonly Promise<ApprovalResolution>[],
  signal?: AbortSignal,
): Promise<ApprovalResolution> {
  // Attach handlers to every already-created provider promise before checking
  // cancellation; a late provider rejection must remain observed after Stop.
  const raced = Promise.race(resolutions);
  if (!signal) return raced;
  if (signal.aborted) {
    void raced.catch(() => undefined);
    return Promise.reject(
      new RuntimeKernelError("turn_cancelled", "Turn cancelled by user."),
    );
  }
  return new Promise<ApprovalResolution>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(
        new RuntimeKernelError("turn_cancelled", "Turn cancelled by user."),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    raced
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
    // Attach contender rejection handlers even if Stop arrived during request append.
    if (signal.aborted) abort();
  });
}
