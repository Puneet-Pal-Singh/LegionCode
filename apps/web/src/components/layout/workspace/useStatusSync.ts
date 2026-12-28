import { useEffect, useRef, type MutableRefObject } from "react";
import type { SessionStatus } from "../../../types/session";

interface UseStatusSyncProps {
  activeRunId: string;
  canonicalRunStatus: string | null;
  isApprovalWaitingRun: boolean;
  pendingApprovalRequestId: string | null;
  stop: () => Promise<boolean>;
  refetchGitStatus: (force?: boolean) => Promise<unknown>;
  onSessionStatusChange?: (runId: string, status: SessionStatus) => void;
}

export interface UseStatusSyncResult {
  handleStopRun: UseStatusSyncProps["stop"];
}

type AppliedRunStatusRef = MutableRefObject<{
  runId: string;
  status: string;
  requestId?: string | null;
} | null>;

function applyCanonicalStatus(
  ref: AppliedRunStatusRef,
  runId: string,
  status: string,
  apply: () => void,
  requestId?: string | null,
): void {
  const last = ref.current;
  if (
    last &&
    last.runId === runId &&
    last.status === status &&
    (requestId === undefined || last.requestId === requestId)
  ) {
    return;
  }
  ref.current = { runId, status, requestId };
  apply();
}

export function useStatusSync({
  activeRunId,
  canonicalRunStatus,
  isApprovalWaitingRun,
  pendingApprovalRequestId,
  stop,
  refetchGitStatus,
  onSessionStatusChange,
}: UseStatusSyncProps): UseStatusSyncResult {
  const lastAppliedCanonicalStatusRef = useRef<{
    runId: string;
    status: string;
    requestId?: string | null;
  } | null>(null);

  useEffect(() => {
    if (!canonicalRunStatus) return;
    if (isApprovalWaitingRun) {
      applyCanonicalStatus(
        lastAppliedCanonicalStatusRef,
        activeRunId,
        "APPROVAL_WAITING",
        () => {
          onSessionStatusChange?.(activeRunId, "waiting_for_approval");
          void refetchGitStatus(true);
        },
        pendingApprovalRequestId,
      );
      return;
    }
    applyCanonicalStatus(
      lastAppliedCanonicalStatusRef,
      activeRunId,
      canonicalRunStatus,
      () =>
        dispatchCanonicalStatus({
          activeRunId,
          canonicalRunStatus,
          onSessionStatusChange,
          refetchGitStatus,
        }),
    );
  }, [
    activeRunId,
    canonicalRunStatus,
    isApprovalWaitingRun,
    onSessionStatusChange,
    pendingApprovalRequestId,
    refetchGitStatus,
  ]);

  return { handleStopRun: stop };
}

interface DispatchCanonicalStatusArgs {
  activeRunId: string;
  canonicalRunStatus: string;
  onSessionStatusChange?: (runId: string, status: SessionStatus) => void;
  refetchGitStatus: (force?: boolean) => Promise<unknown>;
}

function dispatchCanonicalStatus({
  activeRunId,
  canonicalRunStatus,
  onSessionStatusChange,
  refetchGitStatus,
}: DispatchCanonicalStatusArgs): void {
  if (canonicalRunStatus === "RUNNING" || canonicalRunStatus === "CREATED") {
    onSessionStatusChange?.(activeRunId, "running");
    return;
  }
  if (canonicalRunStatus === "PAUSED") {
    onSessionStatusChange?.(activeRunId, "paused");
    void refetchGitStatus(true);
    return;
  }
  if (canonicalRunStatus === "FAILED") {
    onSessionStatusChange?.(activeRunId, "failed");
    void refetchGitStatus(true);
    return;
  }
  if (
    canonicalRunStatus === "COMPLETED" ||
    canonicalRunStatus === "CANCELLED"
  ) {
    onSessionStatusChange?.(activeRunId, "completed");
    void refetchGitStatus(true);
  }
}
