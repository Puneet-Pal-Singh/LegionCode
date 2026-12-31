import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { LifecycleProjection, TurnWorkflowProjection, WorkflowDelegation } from "@legioncode/sdk";

export type WorkerProjection = TurnWorkflowProjection & Partial<Pick<LifecycleProjection, "runtimeAttempt" | "recovery">>;
type Target = {
  panel: HTMLElement;
  // Desktop local controls mount only the active admission's dock. Hosted
  // controls additionally supply their verified canonical projection.
  hosted?: string;
};
type Register = (target: Target) => () => void;
const RegisterParent = createContext<Register | null>(null);
const Parent = createContext<Target | undefined>(undefined);

export function ParentApprovals({ scope, children }: { scope: string; children: ReactNode }) {
  const [entry, setEntry] = useState<{ scope: string; target: Target }>();
  const register = useCallback<Register>(target => {
    setEntry({ scope, target });
    return () => setEntry(last => last?.target === target ? undefined : last);
  }, [scope]);
  return <RegisterParent.Provider value={register}>
    <Parent.Provider value={entry?.scope === scope ? entry.target : undefined}>{children}</Parent.Provider>
  </RegisterParent.Provider>;
}

export function approvalIdentity(projection?: WorkerProjection | null) {
  if (!projection) return;
  const { pendingApproval: pending, runtimeAttempt: attempt } = projection;
  if (!pending || !attempt || pending.decidedAt || pending.decision || projection.terminal || projection.recovery) return;
  return JSON.stringify([attempt.threadId, projection.turnId, attempt.runAttemptId, pending.itemId, pending.approvalId]);
}

export function useParentControls(projection: LifecycleProjection | null | undefined) {
  const register = useContext(RegisterParent);
  const container = useRef<HTMLDivElement>(null);
  const current = useRef<{ target: Target; release: () => void } | null>(null);
  const hosted = approvalIdentity(projection);
  // Local controls don't pass a projection. Check the mounted dock after
  // commit, but publish only changes of element or typed approval identity.
  useLayoutEffect(() => {
    const panel = projection === undefined || hosted
      ? container.current?.querySelector<HTMLElement>('[data-testid="lifecycle-approval"]') : null;
    if (panel && current.current?.target.panel === panel && current.current.target.hosted === hosted) return;
    current.current?.release();
    current.current = null;
    if (panel && register) {
      const target = { panel, hosted: hosted ?? undefined };
      current.current = { target, release: register(target) };
    }
  });
  useLayoutEffect(() => () => {
    current.current?.release();
    current.current = null;
  }, [register]);
  return container;
}

// Steers move the roster's visual anchor, never the active parent attempt.
export const ApprovalParent = createContext<string | undefined>(undefined);
export function useParentTarget(projection: WorkerProjection) {
  const target = useContext(Parent);
  const key = useContext(ApprovalParent);
  if (key && key === approvalIdentity(projection) && (!target?.hosted || target.hosted === key)) return target;
}

export function workerPermissions(projection: WorkerProjection, report: WorkflowDelegation, target?: Target) {
  const attempt = projection.runtimeAttempt;
  const pending = projection.pendingApproval;
  const current = target && pending && !pending.decidedAt && !pending.decision && attempt && attempt.runAttemptId === report.runAttemptId &&
    !projection.terminal && !projection.recovery && !report.parentEnded && !report.attemptEnded &&
    (report.status === "working" || report.status === "unknown");
  return projection.items.flatMap(({ itemId, request, kind, status }) => {
    const worker = request?.worker;
    if (!request || !worker || kind !== "approval_request" || worker.delegationId !== report.delegationId ||
        worker.runAttemptId !== report.runAttemptId) return [];
    const active = current && status === "active" && worker.childTurnId === report.childTurnId && request.state === "pending" &&
      pending?.approvalId === request.requestId && pending.itemId === itemId;
    return [{
      id: request.requestId, state: request.state,
      review: active && target ? () => {
        if (target.panel.isConnected) target.panel.focus();
      } : undefined,
    }];
  });
}
