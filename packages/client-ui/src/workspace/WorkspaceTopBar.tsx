import { Folder } from "lucide-react";
import type { ReactNode } from "react";
import { useWorkspaceSummaryLayout } from "./WorkspaceSummaryLayout.js";

export interface WorkspaceTopBarProps {
  title?: string;
  context?: string;
  leading?: ReactNode;
  actions?: ReactNode;
}

export function WorkspaceTopBar({
  title,
  context,
  leading,
  actions,
}: WorkspaceTopBarProps): React.ReactElement {
  const summaryLayout = useWorkspaceSummaryLayout();
  return (
    <header
      className="lc-workspace-topbar-content"
      style={summaryLayout?.headerInset ? { marginRight: summaryLayout.headerInset } : undefined}
    >
      {context ? (
        <>
          <span className="lc-workspace-topbar-context" title={context}>
            <Folder size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{context}</span>
          </span>
          <span className="lc-workspace-topbar-context-divider" aria-hidden="true">/</span>
        </>
      ) : null}
      {title ? <h1 className="lc-workspace-topbar-title">{title}</h1> : null}
      {leading ? <div className="lc-workspace-topbar-leading">{leading}</div> : null}
      <div className="lc-workspace-topbar-spacer" />
      {actions ? <div className="lc-workspace-topbar-actions shrink-0">{actions}</div> : null}
    </header>
  );
}
