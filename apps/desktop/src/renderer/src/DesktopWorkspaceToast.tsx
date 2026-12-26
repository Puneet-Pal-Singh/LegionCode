import { CircleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";

export interface WorkspaceNotice {
  message: string;
  action?: "folder" | "bootstrap" | "threads" | "projects" | "selection";
}

/** Dismissal affects presentation only. Workspace authority stays with the server. */
export function DesktopWorkspaceToast<Action extends string = NonNullable<WorkspaceNotice["action"]>>({ notice, onAction, onDismiss }: {
  notice: { message: string; action?: Action };
  onAction: (action: Action) => void;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const { message, action } = notice;
  useEffect(() => {
    if (paused || action) return;
    const timer = window.setTimeout(onDismiss, 6500);
    return () => window.clearTimeout(timer);
  }, [notice, paused, action, onDismiss]);

  return (
    <div className="fixed left-1/2 top-14 z-[160] flex w-max max-w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/95 py-2.5 pl-4 pr-2 text-sm text-zinc-100 shadow-2xl backdrop-blur-xl"
      onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <CircleAlert size={16} className="shrink-0 text-amber-300" aria-hidden="true" />
      <span role="alert" className="min-w-0 leading-5 [overflow-wrap:anywhere]">{message}</span>
      {action && (
        <button type="button" className="shrink-0 rounded-lg bg-white/10 px-2.5 py-1.5 font-medium hover:bg-white/15"
          onClick={() => onAction(action)}>
          {action === "folder" ? "Choose folder" : "Retry"}
        </button>
      )}
      <button type="button" aria-label="Dismiss notification" onClick={onDismiss}
        className="shrink-0 rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white">
        <X size={15} />
      </button>
    </div>
  );
}
