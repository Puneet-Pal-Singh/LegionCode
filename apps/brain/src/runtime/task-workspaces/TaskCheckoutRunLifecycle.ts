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
  private draining?: Promise<void>;
  private releasing?: Promise<void>;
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

  private drainWorkers(): Promise<void> {
    return this.draining ??= Promise.resolve().then(() => this.workers?.drain());
  }

  async settle(outcome: TaskCheckoutTerminalOutcome): Promise<TaskCheckout> {
    if (this.settled) {
      throw new Error("Task checkout has already settled");
    }
    // Close even an uncollected worker before the parent can be retained.
    // A rejected drain cannot attest successful parent resource settlement.
    const [drain] = await Promise.allSettled([this.drainWorkers()]);
    const terminal: TaskCheckoutTerminalOutcome =
      drain.status === "rejected" && outcome.status === "settled"
        ? { status: "failed", failureCode: "WORKER_CHECKOUT_DRAIN_UNCONFIRMED" }
        : outcome;
    let checkout: TaskCheckout;
    try {
      checkout = await this.settlement.settleExecution(this.checkoutId, terminal);
    } catch (error) {
      if (drain.status === "rejected") {
        throw new AggregateError(
          [drain.reason, error],
          "Worker drain and checkout settlement failed",
        );
      }
      throw error;
    }
    this.settled = true;
    this.retainedUntilLeaseExpiry =
      terminal.status === "settled" && checkout.status === "settled";
    if (drain.status === "rejected") throw drain.reason;
    return checkout;
  }

  release(): Promise<void> {
    return this.releasing ??= this.releaseResources();
  }

  private async releaseResources(): Promise<void> {
    const [drain] = await Promise.allSettled([this.drainWorkers()]);
    if (!this.retainedUntilLeaseExpiry) {
      try {
        await this.executionSession.release();
      } catch (releaseError) {
        if (drain.status === "rejected") {
          throw new AggregateError(
            [drain.reason, releaseError],
            "Worker drain and parent release failed",
          );
        }
        throw releaseError;
      }
    }
    if (drain.status === "rejected") throw drain.reason;
  }
}
