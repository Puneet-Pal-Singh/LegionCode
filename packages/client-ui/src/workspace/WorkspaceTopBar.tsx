import { ThreadActionsMenu, type ThreadActions } from "../navigation/ThreadActionsMenu.js";
import { SquareDashed } from "lucide-react";
import type { ReactNode } from "react";

export interface WorkspaceTopBarProps {
  title?: string;
  threadActions?: ThreadActions;
  projectName?: string | null;
  leading?: ReactNode;
  actions?: ReactNode;
}

export function WorkspaceTopBar({
  title,
  threadActions,
  projectName,
  leading,
  actions,
}: WorkspaceTopBarProps): React.ReactElement {
  return (
    <header className="lc-workspace-topbar-content">
      {title ? (
        <div className="lc-workspace-topbar-title">
          {!threadActions && projectName !== undefined && (
            <span className="lc-workspace-project" title={projectName || "No project"}>
              {projectName ? <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center rounded bg-blue-400/10 text-[9px] font-medium uppercase text-blue-400">
                {Array.from(projectName.split("/").at(-1) ?? projectName).slice(0, 2).join("")}
              </span> : <SquareDashed size={15} aria-hidden="true" className="shrink-0" />}
              <bdi className="truncate">{projectName || "No project"}</bdi>
              <span aria-hidden="true" className="text-zinc-500">/</span>
            </span>
          )}
          <h1 className="min-w-0 truncate" title={threadActions ? undefined : title} dir="auto">
            {threadActions ? <ThreadActionsMenu key={threadActions.id} actions={threadActions} title={title} /> : title}
          </h1>
        </div>
      ) : null}
      {leading ? <div className="lc-workspace-topbar-leading">{leading}</div> : null}
      <div className="lc-workspace-topbar-spacer" />
      {threadActions?.platform === "web" && threadActions.link && title && (
        <ThreadActionsMenu key={"share-" + threadActions.id} share actions={threadActions} title={title} />
      )}
      {actions ? <div className="lc-workspace-topbar-actions shrink-0">{actions}</div> : null}
    </header>
  );
}
