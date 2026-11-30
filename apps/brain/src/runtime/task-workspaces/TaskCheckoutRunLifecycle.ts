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
  private recoveryRequired = false;

  constructor(
    private readonly checkoutId: TaskCheckout["checkoutId"],
    private readonly settlement: TaskCheckoutSettlementPort,
    private readonly executionSession: SecureExecutionSessionPort,
  ) {}

  get isSettled(): boolean {
    return this.settled;
  }

  /** Unreadable/incomplete canonical evidence cannot retire the original lease. */
  retainForRecovery(): void {
    this.recoveryRequired = true;
  }

  async settle(outcome: TaskCheckoutTerminalOutcome): Promise<TaskCheckout> {
    outcome = Object.freeze({ ...outcome });
    if (this.recoveryRequired) throw new Error("Task checkout requires canonical recovery evidence");
    if (this.settled) {
      throw new Error("Task checkout has already settled");
    }
    const checkout = await this.settlement.settleExecution(
      this.checkoutId,
      outcome,
    );
    if (checkout.checkoutId !== this.checkoutId || checkout.status !== outcome.status ||
        (outcome.status === "failed" && checkout.failureCode !== outcome.failureCode)) {
      this.retainForRecovery();
      throw new Error("Task checkout settlement receipt does not match the original owner");
    }
    this.settled = true;
    this.retainedUntilLeaseExpiry =
      outcome.status === "settled" && checkout.status === "settled";
    return checkout;
  }

  async release(): Promise<void> {
    if (this.recoveryRequired) return;
    if (this.settled && this.retainedUntilLeaseExpiry) return;
    await this.executionSession.release();
  }
}
