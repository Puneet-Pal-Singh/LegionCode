import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import type { SubmitLifecycleApprovalRequest, TurnAdmission } from "@repo/platform-protocol";
import { useLayoutEffect, useRef, useState } from "react";

export interface ApprovalTarget {
  turn: Pick<TurnAdmission["turn"], "id" | "threadId">;
  run: Pick<TurnAdmission["run"], "userId">;
  runAttemptId: TurnAdmission["runAttemptId"];
}

type Decision = SubmitLifecycleApprovalRequest["decision"];
type GrantScope = SubmitLifecycleApprovalRequest["grantScope"];

/** Only command delivery is local state; canonical replay closes the request. */
export function useDesktopApprovalDecision(
  client: AppServerClient,
  admission: ApprovalTarget,
  projection: LifecycleProjection,
  refresh: () => void,
) {
  const approval = projection.pendingApproval;
  const [delivery, setDelivery] = useState<{ decision: Decision; grantScope?: GrantScope } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attempt = projection.runtimeAttempt;
  const identity = approval && !approval.decision && !projection.terminal &&
    projection.turnId === admission.turn.id &&
    (!attempt || (attempt.threadId === admission.turn.threadId && attempt.runAttemptId === admission.runAttemptId))
    ? JSON.stringify([admission.run.userId, admission.turn.threadId, admission.turn.id,
        admission.runAttemptId, approval.approvalId, approval.itemId])
    : null;
  const active = useRef<{ client: AppServerClient; identity: string; request?: Promise<void> } | null>(null);

  useLayoutEffect(() => {
    active.current = identity ? { client, identity } : null;
    setDelivery(null);
    setError(null);
    return () => { active.current = null; };
  }, [client, identity]);

  async function resolve(decision: Decision, grantScope?: GrantScope, workerReviewId?: string): Promise<void> {
    const owner = active.current;
    if (!owner || owner.identity !== identity || owner.client !== client || !approval) return;
    if (owner.request) return owner.request;
    const optionId = decision === "approved"
      ? grantScope && grantScope !== "once" ? `allow_${grantScope}`
        : approval.options.some((option) => option.id === "allow_once") ? "allow_once" : "approve"
      : decision === "denied" ? "deny" : "cancel";
    if (!approval.options.some((option) => option.id === optionId || (decision === "cancelled" && option.id === "abort"))) {
      setError("This decision is not offered by the current runtime request.");
      return;
    }
    setDelivery({ decision, grantScope });
    setError(null);
    const pending = client.submitLifecycleApproval({
      turnId: admission.turn.id, approvalId: approval.approvalId,
      decision, ...(workerReviewId ? { workerReviewId } : {}), ...(grantScope ? { grantScope } : {}),
      decidedBy: admission.run.userId, reason: null,
    }).then((receipt) => {
      if (active.current !== owner) return;
      if (receipt.type !== "approval.decided" || receipt.approvalId !== approval.approvalId ||
        receipt.turnId !== admission.turn.id || receipt.threadId !== admission.turn.threadId ||
        receipt.runAttemptId !== admission.runAttemptId || receipt.payload.status !== decision ||
        receipt.itemId !== approval.itemId || receipt.payload.grantScope !== (grantScope === "once" ? undefined : grantScope)) {
        throw new Error("Approval receipt does not match the admitted request");
      }
      refresh();
      // Keep the controls locked until replay removes this exact pending approval.
    }).catch(() => {
      if (active.current !== owner) return;
      owner.request = undefined;
      setDelivery(null);
      setError("Approval delivery could not be confirmed. The recorded runtime decision remains authoritative; retry or read its status.");
      refresh();
    });
    owner.request = pending;
    return pending;
  }

  return { delivery, error, resolve };
}
