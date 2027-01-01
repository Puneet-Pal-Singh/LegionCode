import { CircleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface WorkspaceToastProps {
  message: string;
  action?: { label: string; run: () => void };
  onDismiss: () => void;
}

/** Actionable failures stay available until explicitly dismissed or resolved. */
export function WorkspaceToast({ message, action, onDismiss }: WorkspaceToastProps) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || action) return;
    const timer = window.setTimeout(onDismiss, 6500);
    return () => window.clearTimeout(timer);
  }, [message, paused, action, onDismiss]);

  // Motion and scrolling workspace containers must not reposition or clip a notice.
  return createPortal(
    <div className="ui-surface-popover fixed left-1/2 top-14 z-[160] flex max-h-[calc(100dvh-4rem)] w-max max-w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-3 overflow-y-auto py-3 pl-4 pr-2 text-sm"
      onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <CircleAlert size={16} className="mt-0.5 shrink-0 text-amber-300" aria-hidden="true" />
      <div className="min-w-0">
        <p role="alert" className="leading-5 [overflow-wrap:anywhere]">{message}</p>
        {action && <button type="button" className="mt-2 rounded-md bg-white/10 px-2.5 py-1.5 font-medium hover:bg-white/15"
          onClick={action.run}>{action.label}</button>}
      </div>
      <button type="button" aria-label="Dismiss notification" onClick={onDismiss}
        className="-mt-1 shrink-0 rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white">
        <X size={15} />
      </button>
    </div>, document.body,
  );
}

export function CloudDestinationToast({ message, onDismiss, onReload, onOpenGit }: Omit<WorkspaceToastProps, "action"> & {
  onReload: () => void;
  onOpenGit?: () => void;
}) {
  return <WorkspaceToast message={message + " Your draft is unchanged."} onDismiss={onDismiss}
    action={{ label: onOpenGit ? "Git & worktrees" : "Reload destination",
      run: () => { onDismiss(); (onOpenGit ?? onReload)(); } }} />;
}
