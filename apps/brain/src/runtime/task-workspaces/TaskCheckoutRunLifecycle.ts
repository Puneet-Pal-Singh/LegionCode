import type { TaskCheckout } from "@repo/platform-protocol";
import type { SecureExecutionSessionPort } from "../../services/secure-execution/SecureExecutionSessionClient";
import type { TaskCheckoutSettlementPort } from "./TaskCheckoutExecutionOrchestrator";

export type TaskCheckoutTerminalOutcome =
  | { readonly status: "settled" }
  | { readonly status: "failed"; readonly failureCode: string };

/**
 * Owns terminal settlement and lease release for one claimed checkout.
 *
 * The request handler coordinates the wider turn pipeline; this collaborator
 * prevents post-run persistence failures from leaking an active checkout and
 * keeps secure-session release idempotent at one explicit boundary.
 */
export class TaskCheckoutRunLifecycle {
  private settled = false;
  private retainedUntilLeaseExpiry = false;

  constructor(
    private readonly checkoutId: TaskCheckout["checkoutId"],
    private readonly settlement: TaskCheckoutSettlementPort,
    private readonly executionSession: SecureExecutionSessionPort,
    private readonly workers?: { drain(): Promise<void> },
  ) {}

  get retainedForReview(): boolean {
    return this.retainedUntilLeaseExpiry;
  }

  get isSettled(): boolean {
    return this.settled;
  }

  async settle(outcome: TaskCheckoutTerminalOutcome): Promise<TaskCheckout> {
    if (this.settled) {
      throw new Error("Task checkout has already settled");
    }
    // Close even an uncollected worker before the parent can be retained.
    // A rejected drain cannot attest successful parent resource settlement.
    const [drain] = await Promise.allSettled([this.workers?.drain()]);
    const checkout = await this.settlement.settleExecution(
      this.checkoutId,
      outcome,
    );
    this.settled = true;
    this.retainedUntilLeaseExpiry =
      outcome.status === "settled" && checkout.status === "settled";
    if (drain?.status === "rejected") throw drain.reason;
    return checkout;
  }

  async release(): Promise<void> {
    try {
      await this.workers?.drain();
    } finally {
      if (!this.retainedUntilLeaseExpiry) await this.executionSession.release();
    }
  }
}
