import type {
  ApprovalRequest,
  PermissionEvaluationResult,
} from "@repo/shared-types";
import { approvalOutcomes } from "@repo/platform-protocol";

type BlockingPermissionResult = Extract<
  PermissionEvaluationResult,
  { kind: "ask" | "deny" }
> | { kind: "decision"; outcome: "denied" | "aborted" | "timed_out" };

export class PermissionGateError extends Error {
  readonly gateResult: BlockingPermissionResult;

  constructor(gateResult: BlockingPermissionResult, message: string) {
    super(message);
    this.name = "PermissionGateError";
    this.gateResult = gateResult;
  }

  static fromAsk(request: ApprovalRequest): PermissionGateError {
    const messageLines = [
      request.title,
      request.reason,
      "Choose an approval action to continue.",
    ];
    return new PermissionGateError(
      { kind: "ask", request },
      messageLines.join("\n"),
    );
  }

  static fromDeny(reason: string): PermissionGateError {
    return new PermissionGateError(
      { kind: "deny", reason },
      reason,
    );
  }

  static fromDecision(outcome: "denied" | "aborted" | "timed_out"): PermissionGateError {
    const message = outcome === "aborted" ? "The approval was cancelled. The action did not run."
      : outcome === "denied" ? "The user declined the request. The action did not run."
      : approvalOutcomes.approval_timed_out.title;
    return new PermissionGateError({ kind: "decision", outcome }, message);
  }
}
