import {
  WorkerApprovalActionSchema, WorkerApprovalReviewSchema, WorkerApprovalScopeSchema,
  type ApprovalRequestedPayload, type Run, type RunAttemptId, type ToolCallItemContent,
  type Turn, type WorkerApprovalScope,
} from "@repo/platform-protocol";

export function sameWorkerScope(actual: WorkerApprovalScope, expected: WorkerApprovalScope) {
  const parsed = WorkerApprovalScopeSchema.safeParse(actual);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(expected);
}

/** Registry normalization can reorder fields and add display information.
 * Compare only strictly decoded execution fields, preserving exact strings. */
export function workerActionIdentity(call: ToolCallItemContent) {
  if ("toolName" in call.input) return;
  const parsed = WorkerApprovalActionSchema.safeParse({ ...call.input, toolName: call.toolName });
  if (parsed.success) return JSON.stringify([call.toolCallId, parsed.data]);
}

/** Build from the authorized call. Only the scope crosses the lifecycle sink. */
export function prepareWorkerApproval(run: Run, turn: Turn, runAttemptId: RunAttemptId,
  request: ApprovalRequestedPayload, delegationId: WorkerApprovalScope["delegationId"],
  childTurnId: string, call: ToolCallItemContent) {
  const parsed = WorkerApprovalReviewSchema.safeParse({
    scope: {
      userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
      turnId: turn.id, runAttemptId, approvalId: request.approvalId, itemId: request.itemId,
      delegationId, childTurnId, toolCallId: call.toolCallId, toolName: call.toolName,
    },
    action: { ...call.input, toolName: call.toolName },
    reviewId: crypto.randomUUID(),
  });
  if (!parsed.success || !request.options.some(option => option.id === "approve" || option.id === "allow_once") ||
      !request.options.some(option => option.id === "deny")) return;
  const review = parsed.data;
  const projected: ApprovalRequestedPayload = {
    approvalId: request.approvalId, itemId: request.itemId,
    question: "Allow this action once in the worker’s private checkout?",
    options: [
      { id: "approve", label: "Allow once", description: null },
      { id: "deny", label: "Deny", description: null },
    ],
    metadata: { workerReview: review.scope, toolName: review.scope.toolName },
  };
  return { review, projected };
}
