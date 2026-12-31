import {
  WorkerApprovalActionSchema, WorkerApprovalReviewSchema, WorkerApprovalScopeSchema,
  type ApprovalRequestedPayload, type ItemId, type Run, type RunAttemptId, type ToolCallItemContent,
  type Turn, type WorkerApprovalScope,
} from "@repo/platform-protocol";

import type { ToolAuthorizationPort } from "./ports.js";
import type { ToolAuthorizationResult } from "./types.js";

export function bindWorkerPolicy(port: ToolAuthorizationPort, run: Run, itemId: ItemId,
  admitted: Exclude<ToolAuthorizationResult, { status: "rejected" }>,
  permissions: { revision: number; invalidated: AbortSignal }, child: AbortSignal, parent?: AbortSignal) {
  const current = () => {
    const live = port.workerPermissions?.();
    return !parent?.aborted && !child.aborted && !permissions.invalidated.aborted &&
      live?.revision === permissions.revision && live.invalidated === permissions.invalidated;
  };
  const toolCall = admitted.toolCall;
  const identity = workerActionIdentity(toolCall);
  return {
    current,
    async reauthorize() {
      if (!identity || !current()) return false;
      const fresh = await port.authorize({ run, itemId, toolCall });
      if (!current() || fresh.status === "rejected" || workerActionIdentity(fresh.toolCall) !== identity) return false;
      if (fresh.status === "authorized") return admitted.status === "authorized";
      return admitted.status === "approval_required" &&
        fresh.request.approvalId === admitted.request.approvalId && fresh.request.itemId === admitted.request.itemId &&
        typeof fresh.request.metadata.grantMatcherKey === "string" &&
        fresh.request.metadata.grantMatcherKey === admitted.request.metadata.grantMatcherKey &&
        fresh.request.options.some(option => option.id === "approve" || option.id === "allow_once");
    },
  };
}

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
