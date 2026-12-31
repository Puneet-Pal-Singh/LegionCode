import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { LifecycleProjection, TurnWorkflowProjection, WorkflowDelegation } from "@legioncode/sdk";

export type WorkerProjection = TurnWorkflowProjection & Partial<Pick<LifecycleProjection, "runtimeAttempt" | "recovery">>;
type Target = {
  panel: HTMLElement;
  // Desktop local controls mount only the active admission's dock. Hosted
  // controls additionally supply their verified canonical projection.
  hosted?: LifecycleProjection;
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

export function useParentControls(projection: LifecycleProjection | null | undefined, children: ReactNode) {
  const register = useContext(RegisterParent);
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!register || projection === null || (projection && !projection.pendingApproval)) return;
    // Focus only. Decisions, options and Stop stay with the existing dock.
    const panel = container.current?.querySelector<HTMLElement>('[data-testid="lifecycle-approval"]');
    if (panel) return register({ panel, hosted: projection });
  }, [register, projection, children]);
  return container;
}

export const useParentTarget = () => useContext(Parent);

export function workerPermissions(projection: WorkerProjection, report: WorkflowDelegation, target?: Target) {
  const attempt = projection.runtimeAttempt;
  const pending = projection.pendingApproval;
  const hosted = target?.hosted;
  const current = target && pending && !pending.decidedAt && !pending.decision && attempt && attempt.runAttemptId === report.runAttemptId &&
    !projection.terminal && !projection.recovery && !report.parentEnded && !report.attemptEnded &&
    (report.status === "working" || report.status === "unknown") &&
    (!hosted || (hosted.turnId === projection.turnId && hosted.runtimeAttempt?.threadId === attempt.threadId &&
      hosted.runtimeAttempt.runAttemptId === attempt.runAttemptId &&
      hosted.pendingApproval?.approvalId === pending?.approvalId && hosted.pendingApproval?.itemId === pending?.itemId));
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
