import { Folder, SquareDashed } from "lucide-react";
import type { ReactNode } from "react";

export interface WorkspaceTopBarProps {
  title?: string;
  projectName?: string | null;
  leading?: ReactNode;
  actions?: ReactNode;
}

export function WorkspaceTopBar({
  title,
  projectName,
  leading,
  actions,
}: WorkspaceTopBarProps): React.ReactElement {
  const ProjectIcon = projectName ? Folder : SquareDashed;
  return (
    <header className="lc-workspace-topbar-content">
      {title ? (
        <div className="lc-workspace-topbar-title">
          {projectName !== undefined && (
            <span className="lc-workspace-project" title={projectName || "No project"}>
              <ProjectIcon size={15} aria-hidden="true" className="shrink-0" />
              <bdi className="truncate">{projectName || "No project"}</bdi>
              <span aria-hidden="true" className="text-zinc-500">/</span>
            </span>
          )}
          <h1 className="truncate" title={title} dir="auto">{title}</h1>
        </div>
      ) : null}
      {leading ? <div className="lc-workspace-topbar-leading">{leading}</div> : null}
      <div className="lc-workspace-topbar-spacer" />
      {actions ? <div className="lc-workspace-topbar-actions shrink-0">{actions}</div> : null}
    </header>
  );
}
