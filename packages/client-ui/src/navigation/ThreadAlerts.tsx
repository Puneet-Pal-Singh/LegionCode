import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, X } from "lucide-react";
import type { ThreadSidebarItem, ThreadSidebarReadModel } from "@legioncode/sdk";
import { updateDevicePreferences, useDevicePreferences } from "../settings/devicePreferences.js";

const alerts = {
  approval: { message: "Approval needed", preference: "alertAttention" },
  input: { message: "Answer needed", preference: "alertAttention" },
  failed: { message: "Task failed", preference: "alertFailed" },
  completed: { message: "Task completed", preference: "alertCompleted" },
} as const;

function alertKind(item: ThreadSidebarItem) {
  if (item.displayStatus === "waiting_for_approval") return alerts.approval;
  if (item.activityRun?.needsInput) return alerts.input;
  if (item.displayStatus === "failed") return alerts.failed;
  if (item.displayStatus === "completed") return alerts.completed;
  return null;
}

type Alert = { selectionId: string; title: string; message: string };

function sendSystemAlert(message: string) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    // Keep workspace and chat names off the lock screen.
    new Notification("LegionCode", { body: message });
  } catch {
    // Some embedded browsers expose Notification without a usable constructor.
    updateDevicePreferences({ systemAlerts: false });
    window.dispatchEvent(new Event("legioncode:notification-unavailable"));
  }
}

/** Observe changes in the same SDK projection as the list, never a history replay. */
export function ThreadAlerts({ model, onSelect }: {
  model: ThreadSidebarReadModel;
  onSelect: (id: string) => void;
}) {
  const { inAppAlerts, systemAlerts, alertAttention, alertCompleted, alertFailed } = useDevicePreferences();
  const previous = useRef(new Map<string, ThreadSidebarItem>());
  const [notice, setNotice] = useState<Alert | null>(null);

  useEffect(() => {
    if (!inAppAlerts && !systemAlerts) {
      previous.current.clear();
      return;
    }
    if (model.status === "loading") return;
    const enabled = { alertAttention, alertCompleted, alertFailed };
    const next = new Map<string, ThreadSidebarItem>();
    for (const item of [...model.pinned, ...model.workspaceGroups.flatMap((group) => group.threads)]) {
      next.set(item.selectionId, item);
      const before = previous.current.get(item.selectionId);
      if (!before || before.workspaceSelectionId !== item.workspaceSelectionId) continue;
      const kind = alertKind(item);
      if (!kind || !enabled[kind.preference]) continue;
      const changedRun = before.activityRun && item.activityRun && before.activityRun.id !== item.activityRun.id;
      if (alertKind(before) === kind && !changedRun) continue;
      const { message } = kind;
      if (document.hidden || !document.hasFocus()) {
        if (systemAlerts) sendSystemAlert(message);
      } else if (inAppAlerts && !item.isSelected) {
        setNotice({ selectionId: item.selectionId, title: item.title, message });
      }
    }
    previous.current = next;
  }, [model, inAppAlerts, systemAlerts, alertAttention, alertCompleted, alertFailed]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!inAppAlerts || !notice || model.selectedSelectionId === notice.selectionId ||
      ![...model.pinned, ...model.workspaceGroups.flatMap((group) => group.threads)]
        .some((item) => item.selectionId === notice.selectionId)) return null;
  return createPortal(
    <div role="status" className="ui-surface-popover fixed bottom-4 right-4 z-[130] flex w-80 max-w-[90vw] items-center gap-3 px-4 py-3">
      <Bell size={16} className="shrink-0 text-emerald-400" aria-hidden />
      <button className="min-w-0 flex-1 text-left" type="button" onClick={() => {
        setNotice(null);
        onSelect(notice.selectionId);
      }}>
        <span className="block text-sm font-medium text-zinc-100">{notice.message}</span>
        <span className="block truncate text-sm text-zinc-400">{notice.title}</span>
      </button>
      <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={16} /></button>
    </div>,
    document.body,
  );
}
