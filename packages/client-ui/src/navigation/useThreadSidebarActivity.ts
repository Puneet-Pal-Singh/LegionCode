import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ThreadSidebarItem,
  ThreadSidebarReadModel,
} from "@legioncode/sdk";

export type SidebarActivitySection = "working" | "done" | "settled";

type ReviewAction = (
  selectionId: string,
  terminalTurnId: string,
  settled: boolean,
) => Promise<void>;

function needsAttention(item: ThreadSidebarItem): boolean {
  return (
    item.displayStatus === "waiting_for_approval" ||
    Boolean(item.activityRun?.needsInput)
  );
}

function groupsFor(
  model: ThreadSidebarReadModel,
  enabled: boolean,
): Record<SidebarActivitySection, ThreadSidebarItem[]> {
  const groups: Record<SidebarActivitySection, ThreadSidebarItem[]> = {
    working: [],
    done: [],
    settled: [],
  };
  if (!enabled) return groups;
  const chats = [
    ...model.pinned,
    ...model.workspaceGroups.flatMap((group) => group.threads),
  ];
  for (const item of chats) {
    if (item.displayStatus === "running" || needsAttention(item)) {
      groups.working.push(item);
    } else if (
      item.activityRun?.outcome ||
      item.activityRun?.isTerminal ||
      item.displayStatus === "completed" ||
      item.displayStatus === "failed"
    ) {
      if (
        item.activityReview &&
        item.activityReview.turnId === item.activityRun?.id
      ) {
        groups.settled.push(item);
      } else {
        groups.done.push(item);
      }
    }
  }

  groups.working.sort(
    (left, right) =>
      Number(needsAttention(right)) - Number(needsAttention(left)) ||
      right.updatedAt.localeCompare(left.updatedAt),
  );
  groups.done.sort((left, right) =>
    (right.activityRun?.finishedAt ?? right.updatedAt).localeCompare(
      left.activityRun?.finishedAt ?? left.updatedAt,
    ),
  );
  groups.settled.sort((left, right) =>
    (right.activityReview?.settledAt ?? right.updatedAt).localeCompare(
      left.activityReview?.settledAt ?? left.updatedAt,
    ),
  );
  return groups;
}

export function useThreadSidebarActivity(
  model: ThreadSidebarReadModel,
  onReview?: ReviewAction,
  enabled = true,
) {
  const groups = useMemo(() => groupsFor(model, enabled), [model, enabled]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [undoTarget, setUndoTarget] = useState<{
    selectionId: string;
    turnId: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (!undoTarget) return;
    const timeout = window.setTimeout(() => setUndoTarget(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [undoTarget]);

  const updateReview = async (item: ThreadSidebarItem, settled: boolean) => {
    const terminalTurnId = item.activityRun?.id;
    if (!onReview || !terminalTurnId || pending.current) return;
    pending.current = true;
    setPendingId(item.selectionId);
    setError(null);
    setUndoTarget(null);
    try {
      await onReview(item.selectionId, terminalTurnId, settled);
      if (settled)
        setUndoTarget({
          selectionId: item.selectionId,
          turnId: terminalTurnId,
        });
    } catch {
      setError(
        settled
          ? "Couldn’t settle this chat. Refresh and try again."
          : "Couldn’t move this chat to Done. Refresh and try again.",
      );
    } finally {
      pending.current = false;
      setPendingId(null);
    }
  };

  const undoItem =
    undoTarget &&
    groups.settled.find(
      (item) =>
        item.selectionId === undoTarget.selectionId &&
        item.activityRun?.id === undoTarget.turnId,
    );

  return {
    groups,
    settle: (item: ThreadSidebarItem) => void updateReview(item, true),
    restore: (item: ThreadSidebarItem) => void updateReview(item, false),
    undo:
      undoItem && !pendingId ? () => void updateReview(undoItem, false) : null,
    dismissUndo: () => setUndoTarget(null),
    pendingId,
    error,
  };
}
