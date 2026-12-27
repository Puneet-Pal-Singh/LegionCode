import { SavedReadView } from "./DesktopSavedRead";
import type { HarnessKind } from "@repo/platform-protocol";
import { SourcesPanel, WorkspaceToolsPanel, type WorkspaceToolsPanelProps } from "@legioncode/client-ui";
import { useEffect, useRef, useState } from "react";
import { DesktopLocalAgents } from "./DesktopLocalAgents";
import { BrowserUrlSchema, browserAddress, isSidebarBrowserAddress } from "../../shared/desktop-browser";
import type { DesktopSidebarTab } from "./useDesktopSidebarTabs";

type DesktopSidebarFrameProps = WorkspaceToolsPanelProps<DesktopSidebarTab> & {
  onShow: () => void;
  onOpenBrowser?: (url?: string) => void;
  onOpenAgent?: (kind: HarnessKind) => boolean;
};

export function DesktopSidebarFrame({ onShow, onOpenBrowser, onOpenAgent, ...props }: DesktopSidebarFrameProps) {
  const panel = useRef<HTMLElement>(null);
  const [browserLimitReached, setBrowserLimitReached] = useState(false);

  // Electron blocks popups. Keep source links inside their own workspace,
  // including when its browser panel is currently hidden.
  useEffect(() => {
    const workspace = panel.current?.closest<HTMLElement>(".desktop-workspace-frame");
    if (!workspace) return;
    if (onOpenBrowser) setBrowserLimitReached(false);
    const openSource = (event: MouseEvent) => {
      if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[data-conversation-link]");
      if (!anchor) return;
      event.preventDefault();
      const url = BrowserUrlSchema.safeParse(anchor.getAttribute("href"));
      if (!url.success) return;
      onShow();
      if (onOpenBrowser) onOpenBrowser(url.data);
      else setBrowserLimitReached(true);
    };
    workspace.addEventListener("click", openSource);
    return () => workspace.removeEventListener("click", openSource);
  }, [onOpenBrowser, onShow]);

  return (
    <WorkspaceToolsPanel
      {...props}
      children={(tab, active) => tab.kind === "sources" ? active && props.visible && <SourcesPanel />
        : tab.kind === "file" ? <SavedReadView file={tab} openFiles={props.actions.files} /> : props.children(tab, active)}
      className="desktop-sidebar-panel"
      panelRef={panel}
      browser={onOpenBrowser && {
        isAddress: isSidebarBrowserAddress,
        open: (input) => {
          const url = browserAddress(input);
          if (!url) return false;
          onOpenBrowser(url);
          return true;
        },
      }}
      notice={browserLimitReached && (
        <p className="desktop-sidebar-browser-input-error" role="status">
          Close a browser tab to open this link.
        </p>
      )}
      launcherFooter={onOpenAgent && <DesktopLocalAgents onOpen={onOpenAgent} />}
    />
  );
}
