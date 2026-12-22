import { useAppAccount } from "../account/AccountProvider.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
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
  unavailable?: (selectionId: string, action: "organize") => string | undefined,
) {
  const groups = useMemo(() => groupsFor(model, enabled), [model, enabled]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const pending = useRef<symbol | null>(null);
  const account = useAppAccount()?.user.id;
  useLayoutEffect(() => {
    setPendingId(null);
    setProgress(null);
    setError(null);
    return () => { pending.current = null; };
  }, [account]);

  const eligible = onReview ? groups.done.filter(item =>
    item.activityRun?.id && (item.activityRun.outcome || item.activityRun.isTerminal) &&
    !unavailable?.(item.selectionId, "organize"),
  ) : [];

  // Snapshot the full Done section at click time. Hosted mutations are serial,
  // and each owner rejects a receipt if the chat has moved to another turn.
  const updateReview = async (items: ThreadSidebarItem[], settled: boolean) => {
    if (!onReview || !items.length || pending.current) return;
    const token = Symbol();
    pending.current = token;
    setError(null);
    let failures = 0;
    for (const [index, item] of items.entries()) {
      if (pending.current !== token) return;
      const terminalTurnId = item.activityRun?.id;
      if (!terminalTurnId) continue;
      setPendingId(item.selectionId);
      if (items.length > 1) setProgress(`Settling ${index + 1}/${items.length}`);
      try {
        await onReview(item.selectionId, terminalTurnId, settled);
      } catch {
        failures++;
      }
    }
    if (pending.current !== token) return;
    pending.current = null;
    setPendingId(null);
    setProgress(null);
    if (failures) {
      setError(items.length > 1
        ? `Couldn’t settle ${failures} of ${items.length} chats. Refresh and try again.`
        : settled
          ? "Couldn’t settle this chat. Refresh and try again."
          : "Couldn’t move this chat to Done. Refresh and try again.");
    }
  };

  return {
    groups,
    settle: (item: ThreadSidebarItem) => void updateReview([item], true),
    restore: (item: ThreadSidebarItem) => void updateReview([item], false),
    settleAll: () => void updateReview(eligible, true),
    eligibleCount: eligible.length,
    progress,
    pendingId,
    error,
  };
}
