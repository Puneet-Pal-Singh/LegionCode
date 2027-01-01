import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { workerScope } from "./workerSelection.js";
import type { LifecycleProjection, TurnWorkflowProjection, WorkflowDelegation } from "@legioncode/sdk";
import { WorkerApprovalScopeSchema, type WorkerApprovalScope } from "@repo/platform-protocol";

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
const LocalOwner = createContext<string | undefined>(undefined);

export function ParentApprovals({ scope, children }: { scope: string; children: ReactNode }) {
  const [entry, setEntry] = useState<{ scope: string; target: Target }>();
  const register = useCallback<Register>(target => {
    setEntry({ scope, target });
    return () => setEntry(last => last?.target === target ? undefined : last);
  }, [scope]);
  return <RegisterParent.Provider value={register}>
    <LocalOwner.Provider value={workerScope(scope)?.localOwner}>
      <Parent.Provider value={entry?.scope === scope ? entry.target : undefined}>{children}</Parent.Provider>
    </LocalOwner.Provider>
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

// Local checkout actions request approval on the root turn, even when
// the nested worker's activity is recorded in a direct child's transcript.
export const LocalCheckoutApproval = createContext<{
  scope: WorkerApprovalScope;
  target?: Target;
} | undefined>(undefined);

export function useLocalCheckoutApproval(projection: WorkerProjection) {
  const target = useParentTarget(projection);
  const active = useContext(ApprovalParent);
  const owner = useContext(LocalOwner);
  return useMemo(() => localCheckoutApproval(projection, active, owner, target), [projection, active, owner, target]);
}

function localCheckoutApproval(projection: WorkerProjection, active?: string, owner?: string, target?: Target) {
  const pending = projection.pendingApproval;
  if (!active || !pending || !projection.nativeSubagentSpawnWorkerId ||
      active !== approvalIdentity(projection)) return;
  const scope = WorkerApprovalScopeSchema.safeParse(pending.metadata?.workerReview).data;
  if (!scope || scope.userId !== owner || scope.threadId !== projection.runtimeAttempt?.threadId ||
      scope.turnId !== projection.turnId || scope.runAttemptId !== projection.runtimeAttempt.runAttemptId ||
      scope.itemId !== pending.itemId || scope.approvalId !== pending.approvalId) return;
  const request = projection.items.find(item => item.itemId === scope.itemId && item.kind === "approval_request" &&
    item.status === "active" && item.request?.state === "pending" && item.request.requestId === scope.approvalId);
  if (!request?.parentItemId || !projection.items.some(item => item.itemId === request.parentItemId &&
      item.kind === "tool_call" && item.status === "active" && item.toolCallId === scope.toolCallId)) return;
  return { scope, target };
}

export function workerPermissions(projection: WorkerProjection, report: WorkflowDelegation, target?: Target) {
  const pending = projection.pendingApproval;
  // A restored request can still block the worker before its parent dock mounts.
  const current = approvalIdentity(projection) !== undefined &&
    projection.runtimeAttempt?.runAttemptId === report.runAttemptId &&
    !report.parentEnded && !report.attemptEnded &&
    (report.status === "working" || report.status === "unknown");
  return projection.items.flatMap(({ itemId, request, kind, status }) => {
    const worker = request?.worker;
    if (!request || !worker || kind !== "approval_request" || worker.delegationId !== report.delegationId ||
        worker.runAttemptId !== report.runAttemptId) return [];
    const active = current && status === "active" && worker.childTurnId === report.childTurnId && request.state === "pending" &&
      pending?.approvalId === request.requestId && pending.itemId === itemId;
    return [{
      id: request.requestId, state: request.state, active,
      review: active && target ? () => {
        if (target.panel.isConnected) target.panel.focus();
      } : undefined,
    }];
  });
}
