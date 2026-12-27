import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ApprovalDecisionKind, ApprovalRequest } from "@repo/shared-types";
import { RiskyActionCategorySchema, CommitReviewSchema } from "@repo/shared-types";
import { ApprovalIdSchema, projectApprovalPresentation } from "@legioncode/sdk";
import { createWebPlatformClient } from "../../../services/api/platformClient";
import type {
  LifecycleProjection,
  LifecycleProjectionApproval,
  PlatformClient,
  SubmitLifecycleApprovalRequest,
} from "@legioncode/sdk";
import { getDisplayedApprovalDecisions, useCommitReview } from "@legioncode/client-ui";
import { CONVERSATION_RECOVERY_REASON } from "../../../hooks/chat/useConversationMutationAvailability";

interface ApprovalControllerInput {
  reviewClient: Pick<import("@legioncode/sdk").AppServerClient, "getCommitReview">;
  lifecycleProjection: LifecycleProjection | null;
  sessionId: string;
  lifecycleClient?: Pick<PlatformClient, "submitLifecycleApproval">;
  isMutationAllowed: () => boolean;
}

type PendingApprovalState = {
  attempt: LifecycleProjection["runtimeAttempt"];
  request: ApprovalRequest;
  approval: LifecycleProjectionApproval;
  turnId: LifecycleProjection["turnId"];
};

export function useApprovalController(input: ApprovalControllerInput) {
  const lifecycleClient = useMemo(
    () => input.lifecycleClient ?? createWebPlatformClient(),
    [input.lifecycleClient],
  );
  const pending = useMemo(
    () => buildLifecycleApprovalState(input.lifecycleProjection),
    [input.lifecycleProjection],
  );
  const review = useCommitReview(input.reviewClient, pending?.turnId, pending?.approval);
  const identity = pending ? JSON.stringify([
    input.sessionId, pending.turnId, pending.attempt?.threadId, pending.attempt?.runAttemptId,
    pending.approval.approvalId, pending.approval.itemId,
    review?.key,
  ]) : null;
  const current = useRef({ identity, input });
  const submitting = useRef(new Map<string, ApprovalDecisionKind>());
  const [busyDecision, setBusyDecision] = useState<ApprovalDecisionKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resolvedRequestId, setResolvedRequestId] = useState<string | null>(null);

  useLayoutEffect(() => {
    current.current = { identity: identity === resolvedRequestId ? null : identity, input };
    return () => { current.current.identity = null; };
  }, [identity, input, resolvedRequestId]);
  useLayoutEffect(() => {
    // A request can still be in flight when the next one arrives via replay.
    setBusyDecision(identity ? submitting.current.get(identity) ?? null : null);
    setError(null);
    if (!identity) setResolvedRequestId(null);
  }, [identity]);

  const pendingApproval = identity === resolvedRequestId ? null : pending?.request ?? null;
  const resolve = useCallback(
    async (decision: ApprovalDecisionKind, grantScope?: SubmitLifecycleApprovalRequest["grantScope"]) => {
      if (!identity || !pending || !pendingApproval?.availableDecisions.includes(decision) ||
          current.current.identity !== identity || !current.current.input.isMutationAllowed() ||
          submitting.current.has(identity)) return;
      submitting.current.set(identity, decision);
      setBusyDecision(decision);
      setError(null);
      try {
        await submitDecision(lifecycleClient, pending, decision, grantScope, review?.acknowledgment);
        if (current.current.identity === identity) {
          current.current.identity = null;
          setBusyDecision(null);
          setResolvedRequestId(identity);
        }
      } catch (error) {
        if (current.current.identity === identity) {
          setBusyDecision(null);
          setError(error instanceof Error ? error.message : "Failed to resolve approval request.");
        }
      } finally {
        submitting.current.delete(identity);
      }
    },
    [identity, lifecycleClient, pending, pendingApproval, review?.acknowledgment],
  );
  const mutationAllowed = input.isMutationAllowed();

  return {
    reviewingCommit: !!review,
    pendingApproval: review && pendingApproval ? { ...pendingApproval, command: review.text } : pendingApproval,
    decisions: mutationAllowed ? getDisplayedApprovalDecisions(pendingApproval)
      .filter(option => !review || !!review.acknowledgment || option === "deny" || option === "abort") : [],
    grantOptions: pending?.approval.options ?? [],
    busyDecision,
    error: mutationAllowed ? error : CONVERSATION_RECOVERY_REASON,
    resolve,
  };
}

function buildLifecycleApprovalState(
  projection: LifecycleProjection | null,
): PendingApprovalState | null {
  const approval = projection?.pendingApproval;
  if (!projection || projection.terminal || !approval || approval.decision) {
    return null;
  }
  const presentation = projectApprovalPresentation(approval);
  const commit = approval.metadata?.toolName === "git_commit";
  return {
    attempt: projection.runtimeAttempt,
    approval,
    turnId: projection.turnId,
    request: {
      requestId: approval.approvalId,
      runId: projection.turnId,
      turnId: projection.turnId,
      itemId: approval.itemId,
      origin: "agent",
      // Older lifecycle events predate canonical category metadata. New
      // approvals carry a registry-derived category validated by the shared
      // schema; keep the legacy fallback for those historical events.
      category: RiskyActionCategorySchema.catch("shell_command").parse(
        approval.metadata?.category,
      ),
      title: presentation.title ?? approval.question,
      reason: approval.question,
      command: presentation.command,
      ...(presentation.available ? { cwd: presentation.cwd } : {}),
      actionFingerprint: `${projection.turnId}:${projection.runtimeAttempt?.runAttemptId ?? ""}:${approval.approvalId}:${approval.itemId}`,
      availableDecisions: getCanonicalApprovalDecisions(approval).filter(option =>
        !commit || option === "deny" || option === "abort" || (option === "allow_once" && presentation.status === "commit_review")),
      createdAt: approval.requestedAt,
    },
  };
}

function getCanonicalApprovalDecisions(
  approval: LifecycleProjectionApproval,
): ApprovalDecisionKind[] {
  const optionIds = new Set(approval.options.map((option) => option.id));
  const decisions: ApprovalDecisionKind[] = [];
  if (optionIds.has("approve") || optionIds.has("allow_once")) {
    decisions.push("allow_once");
  }
  if (optionIds.has("allow_matching_in_chat")) {
    decisions.push("allow_persistent_rule");
  }
  if (optionIds.has("deny")) decisions.push("deny");
  if (optionIds.has("cancel") || optionIds.has("abort")) {
    decisions.push("abort");
  }
  return decisions;
}

async function submitDecision(
  client: Pick<PlatformClient, "submitLifecycleApproval">,
  { approval, turnId, attempt }: PendingApprovalState,
  decision: ApprovalDecisionKind,
  scope?: SubmitLifecycleApprovalRequest["grantScope"],
  acknowledgment?: string,
): Promise<void> {
  const grantScope = decision === "allow_once" ? "once"
    : decision === "allow_persistent_rule" ? scope : undefined;
  if (decision === "allow_persistent_rule" && (!grantScope || grantScope === "once" ||
      !approval.options.some(option => option.id === `allow_${grantScope}`))) {
    throw new Error("This request no longer offers the selected permission.");
  }
  const status = mapApprovalDecision(decision);
  let reason = null;
  if (status === "approved" && approval.metadata?.toolName === "git_commit") {
    const review = CommitReviewSchema.parse(approval.metadata.commitReview);
    if (review.expiresAt <= Date.now() || !acknowledgment || decision !== "allow_once")
      throw new Error("Commit review changed or expired.");
    reason = acknowledgment;
  }
  const receipt = await client.submitLifecycleApproval({
    turnId,
    approvalId: ApprovalIdSchema.parse(approval.approvalId),
    decision: status,
    ...(grantScope ? { grantScope } : {}),
    decidedBy: null,
    reason,
  });
  if (receipt.type !== "approval.decided" || receipt.turnId !== turnId ||
      (attempt && (receipt.threadId !== attempt.threadId || receipt.runAttemptId !== attempt.runAttemptId)) ||
      receipt.approvalId !== approval.approvalId || receipt.itemId !== approval.itemId ||
      receipt.payload.status !== status ||
      (approval.metadata?.toolName === "git_commit" && receipt.payload.reason !== reason) ||
      receipt.payload.grantScope !== (grantScope === "once" ? undefined : grantScope)) {
    throw new Error("Could not confirm this decision. Check the pending request and retry.");
  }
}

function mapApprovalDecision(
  decision: ApprovalDecisionKind,
): "approved" | "denied" | "cancelled" {
  switch (decision) {
    case "deny":
      return "denied";
    case "abort":
      return "cancelled";
    case "allow_once":
    case "allow_for_run":
    case "allow_persistent_rule":
      return "approved";
  }
}
