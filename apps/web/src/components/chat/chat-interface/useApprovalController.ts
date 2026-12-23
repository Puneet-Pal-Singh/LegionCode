import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { ApprovalDecisionKind, ApprovalRequest } from "@repo/shared-types";
import { RiskyActionCategorySchema } from "@repo/shared-types";
import { ApprovalIdSchema, projectApprovalPresentation } from "@legioncode/sdk";
import { createWebPlatformClient } from "../../../services/api/platformClient";
import type {
  LifecycleProjection,
  LifecycleProjectionApproval,
  PlatformClient,
  SubmitLifecycleApprovalRequest,
} from "@legioncode/sdk";
import { getDisplayedApprovalDecisions } from "@legioncode/client-ui";
import { CONVERSATION_RECOVERY_REASON } from "../../../hooks/chat/useConversationMutationAvailability";

interface ApprovalControllerInput {
  lifecycleProjection: LifecycleProjection | null;
  sessionId: string;
  lifecycleClient?: Pick<PlatformClient, "submitLifecycleApproval">;
  isMutationAllowed: () => boolean;
}

type PendingApprovalState = {
  source: "lifecycle";
  request: ApprovalRequest;
  approval: LifecycleProjectionApproval;
  turnId: LifecycleProjection["turnId"];
};

export function useApprovalController(input: ApprovalControllerInput) {
  const lifecycleClient = useMemo(
    () => input.lifecycleClient ?? createWebPlatformClient(),
    [input.lifecycleClient],
  );
  const [busyDecision, setBusyDecision] = useState<ApprovalDecisionKind | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [resolvedRequestId, setResolvedRequestId] = useState<string | null>(
    null,
  );
  const submittingRef = useRef(false);
  const current = useRef(input);
  useLayoutEffect(() => { current.current = input; }, [input]);
  const pendingApprovalState = useMemo(
    () =>
      buildPendingApprovalState({
        lifecycleProjection: input.lifecycleProjection,
      }),
    [input.lifecycleProjection],
  );
  const projectedApproval = pendingApprovalState?.request ?? null;
  const approvalIdentity = projectedApproval
    ? `${input.sessionId}:${projectedApproval.turnId}:${projectedApproval.requestId}`
    : null;
  const pendingApproval =
    approvalIdentity === resolvedRequestId ? null : projectedApproval;

  useApprovalLifecycle(
    projectedApproval,
    input.sessionId,
    setResolvedRequestId,
    setError,
  );

  const resolve = useCallback(
    (decision: ApprovalDecisionKind, grantScope?: SubmitLifecycleApprovalRequest["grantScope"]) => {
      if (!input.isMutationAllowed() || !current.current.isMutationAllowed() ||
          current.current.sessionId !== input.sessionId ||
          current.current.lifecycleProjection?.turnId !== pendingApprovalState?.turnId ||
          current.current.lifecycleProjection?.pendingApproval?.approvalId !== pendingApprovalState?.approval.approvalId)
        return Promise.resolve();
      return resolveDecision({
        decision, grantScope,
        lifecycleClient,
        pendingApprovalState,
        submittingRef,
        setBusyDecision,
        setError,
        setResolvedRequestId,
        resolvedApprovalIdentity: approvalIdentity,
      });
    },
    [approvalIdentity, input, lifecycleClient, pendingApprovalState],
  );
  const mutationAllowed = input.isMutationAllowed();

  return {
    pendingApproval,
    decisions: mutationAllowed ? getDisplayedApprovalDecisions(pendingApproval) : [],
    grantOptions: pendingApprovalState?.approval.options ?? [],
    busyDecision,
    error: mutationAllowed ? error : CONVERSATION_RECOVERY_REASON,
    resolve,
  };
}

function buildPendingApprovalState(input: {
  lifecycleProjection: LifecycleProjection | null;
}): PendingApprovalState | null {
  return buildLifecycleApprovalState(input.lifecycleProjection);
}

function buildLifecycleApprovalState(
  projection: LifecycleProjection | null,
): PendingApprovalState | null {
  const approval = projection?.pendingApproval;
  if (!projection || !approval || approval.decision) {
    return null;
  }
  const presentation = projectApprovalPresentation(approval);
  return {
    source: "lifecycle",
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
      actionFingerprint: `${projection.turnId}:${approval.approvalId}`,
      availableDecisions: getCanonicalApprovalDecisions(approval),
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

function useApprovalLifecycle(
  projected: ApprovalRequest | null,
  sessionId: string,
  setResolvedRequestId: Dispatch<SetStateAction<string | null>>,
  setError: Dispatch<SetStateAction<string | null>>,
) {
  const approvalIdentity = projected
    ? `${sessionId}:${projected.turnId}:${projected.requestId}`
    : null;
  useEffect(() => {
    setError(null);
  }, [approvalIdentity, setError]);
  useEffect(() => {
    if (!projected) {
      setResolvedRequestId(null);
    }
  }, [projected, setResolvedRequestId]);
}

interface ResolveDecisionInput {
  readonly decision: ApprovalDecisionKind;
  readonly grantScope?: SubmitLifecycleApprovalRequest["grantScope"];
  readonly lifecycleClient: Pick<PlatformClient, "submitLifecycleApproval">;
  readonly pendingApprovalState: PendingApprovalState | null;
  readonly submittingRef: MutableRefObject<boolean>;
  readonly setBusyDecision: Dispatch<
    SetStateAction<ApprovalDecisionKind | null>
  >;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setResolvedRequestId: Dispatch<SetStateAction<string | null>>;
  readonly resolvedApprovalIdentity: string | null;
}

async function resolveDecision(input: ResolveDecisionInput): Promise<void> {
  if (input.submittingRef.current || !input.pendingApprovalState) {
    return;
  }
  input.submittingRef.current = true;
  input.setBusyDecision(input.decision);
  input.setError(null);
  try {
    if (input.pendingApprovalState.source === "lifecycle") {
      const { approval, turnId } = input.pendingApprovalState;
      const grantScope = input.decision === "allow_once" ? "once"
        : input.decision === "allow_persistent_rule" ? input.grantScope : undefined;
      if (input.decision === "allow_persistent_rule" && (!grantScope || grantScope === "once" ||
          !approval.options.some(option => option.id === `allow_${grantScope}`))) {
        throw new Error("This request no longer offers the selected permission.");
      }
      const receipt = await input.lifecycleClient.submitLifecycleApproval({
        turnId,
        approvalId: ApprovalIdSchema.parse(approval.approvalId),
        decision: mapApprovalDecision(input.decision),
        ...(grantScope ? { grantScope } : {}),
        decidedBy: null,
        reason: null,
      });
      if (receipt.type !== "approval.decided" || receipt.turnId !== turnId ||
          receipt.approvalId !== approval.approvalId || receipt.itemId !== approval.itemId ||
          receipt.payload.status !== mapApprovalDecision(input.decision) ||
          receipt.payload.grantScope !== (grantScope === "once" ? undefined : grantScope)) {
        throw new Error("Could not confirm this decision. Check the pending request and retry.");
      }
    }
    if (input.resolvedApprovalIdentity) {
      input.setResolvedRequestId(input.resolvedApprovalIdentity);
    }
  } catch (error) {
    input.setError(
      error instanceof Error
        ? error.message
        : "Failed to resolve approval request.",
    );
  } finally {
    input.submittingRef.current = false;
    input.setBusyDecision(null);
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
