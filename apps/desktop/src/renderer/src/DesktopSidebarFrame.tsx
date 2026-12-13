import type { HarnessKind } from "@repo/platform-protocol";
import { DesktopLocalAgents } from "./DesktopLocalAgents";
import { Resizer } from "@legioncode/client-ui";
import { FileDiff, FolderOpen, Globe2, Maximize2, Minimize2, PanelRight, Plus, Search, SquareTerminal, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { BrowserUrlSchema, browserAddress, isSidebarBrowserAddress } from "../../shared/desktop-browser";
import type { DesktopSidebarTab } from "./useDesktopSidebarTabs";

const tools = [
  { id: "browser", title: "Browser", Icon: Globe2 },
  { id: "terminal", title: "Terminal", Icon: SquareTerminal },
  { id: "files", title: "Files", Icon: FolderOpen },
  { id: "changes", title: "Changes", Icon: FileDiff },
] as const;
const tabIcons = { new: Plus, terminal: SquareTerminal, files: FolderOpen, changes: FileDiff, browser: Globe2 };

export type DesktopSidebarTools = Partial<Record<(typeof tools)[number]["id"], () => void>>;

export function DesktopSidebarFrame({
  tabs, activeId, dockedTabId, onSelectTab, onCloseTab, onAddTab, onResize, onClose, onShow, onSearchFiles, onOpenBrowser, onOpenAgent, actions, visible = true, children,
}: {
  tabs: readonly DesktopSidebarTab[];
  activeId: string;
  dockedTabId?: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onAddTab: () => void;
  onResize?: (width: number) => void;
  onClose?: () => void;
  onShow: () => void;
  onSearchFiles?: (query: string) => void;
  onOpenBrowser?: (url?: string) => void;
  onOpenAgent?: (kind: HarnessKind) => boolean;
  actions: DesktopSidebarTools;
  visible?: boolean;
  children: (tab: DesktopSidebarTab, active: boolean) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [dockHeight, setDockHeight] = useState(260);
  const [invalidAddressTab, setInvalidAddressTab] = useState<string | null>(null);
  const [browserLimitReached, setBrowserLimitReached] = useState(false);
  const launcherSearch = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const activeTabId = baseId + "-tab-" + activeId;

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

  useEffect(() => {
    if (!visible) {
      setExpanded(false);
      return;
    }
    const active = document.getElementById(activeTabId);
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, visible]);

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (event.key === "Delete") {
      event.preventDefault();
      onCloseTab(tabs[index]!.id);
      requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
    } else if (next !== undefined) {
      event.preventDefault();
      const id = tabs[next]!.id;
      onSelectTab(id);
      document.getElementById(baseId + "-tab-" + id)?.focus();
    }
  };

  const launchBrowser = (input: string, tabId: string) => {
    const url = browserAddress(input);
    if (url) onOpenBrowser?.(url);
    else setInvalidAddressTab(tabId);
  };

  return (
    <aside ref={panel} className="desktop-sidebar-panel" data-expanded={expanded && visible} aria-label="Workspace tools"
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
      }}>
      {!expanded && onResize ? (
        <Resizer side="right" onResize={(delta) => {
          if (panel.current) onResize(panel.current.offsetWidth + delta);
        }} />
      ) : null}
      <header className="desktop-sidebar-tab-bar">
        <div ref={tablist} role="tablist" aria-label="Right sidebar tabs" className="desktop-sidebar-tabs">
          {tabs.map((tab, index) => {
            const Icon = tabIcons[tab.kind];
            const active = tab.id === activeId;
            const tabId = baseId + "-tab-" + tab.id;
            return (
              <div key={tab.id} className="desktop-sidebar-tab" data-active={active}>
                <button type="button" role="tab" className="desktop-sidebar-tab-label"
                  id={tabId} aria-controls={baseId + "-panel-" + tab.id} aria-selected={active}
                  tabIndex={active ? 0 : -1} title={tab.title} onClick={() => onSelectTab(tab.id)}
                  onKeyDown={(event) => onTabKey(event, index)}>
                  <Icon size={14} strokeWidth={1.65} aria-hidden="true" />
                  <span>{tab.title}</span>
                </button>
                <button type="button" className="desktop-sidebar-tab-close"
                  tabIndex={active ? 0 : -1} aria-label={`Close ${tab.title} tab`}
                  onClick={() => {
                    onCloseTab(tab.id);
                    requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
                  }}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" className="desktop-sidebar-tab-action" aria-label="Add sidebar tab" title="Add tab"
          onClick={() => {
            onAddTab();
            requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
          }}>
          <Plus size={16} aria-hidden="true" />
        </button>
        <div className="desktop-sidebar-window-actions">
          <button type="button" className="desktop-sidebar-tab-action"
            aria-label={expanded ? "Restore sidebar size" : "Expand right sidebar"}
            title={expanded ? "Restore sidebar size" : "Expand sidebar"}
            onClick={() => setExpanded((value) => !value)}>
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          {onClose ? (
            <button type="button" className="desktop-sidebar-tab-action" aria-label="Close right sidebar"
              title="Close right sidebar" onClick={onClose}>
              <PanelRight size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>
      {browserLimitReached && <p className="desktop-sidebar-browser-input-error" role="status">
        Close a browser tab to open this link.
      </p>}
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        const docked = !active && tab.id === dockedTabId;
        return (
          <div key={tab.id} className="desktop-sidebar-tab-panel" role="tabpanel"
            id={baseId + "-panel-" + tab.id} aria-labelledby={baseId + "-tab-" + tab.id}
            hidden={!active && !docked} data-docked={docked || undefined}
            style={docked ? { height: dockHeight } : undefined}>
            {docked ? <Resizer side="right" orientation="vertical"
              className="top-0"
              onResize={(delta) => setDockHeight((height) => {
                const measured = panel.current?.querySelector<HTMLElement>('[data-docked="true"]')?.offsetHeight ?? height;
                return Math.max(120, measured + delta);
              })} /> : null}
            {tab.kind === "new" ? active && (
              <div className="desktop-sidebar-launcher">
                <form className="desktop-sidebar-search" onSubmit={(event) => {
                    event.preventDefault();
                    const query = new FormData(event.currentTarget).get("query");
                    if (typeof query !== "string") return;
                    const value = query.trim();
                    if (onOpenBrowser && (isSidebarBrowserAddress(value) || !onSearchFiles)) {
                      if (value) launchBrowser(value, tab.id);
                    } else {
                      onSearchFiles?.(value);
                    }
                  }}>
                    <Search size={15} strokeWidth={1.65} aria-hidden="true" />
                    <input ref={launcherSearch} type="search" name="query" disabled={!onSearchFiles && !onOpenBrowser}
                      aria-label={onSearchFiles && onOpenBrowser ? "Search files or enter a URL"
                        : onOpenBrowser ? "Enter a URL" : "Search workspace files"}
                      aria-invalid={invalidAddressTab === tab.id}
                      onChange={() => setInvalidAddressTab(null)}
                      placeholder={onSearchFiles && onOpenBrowser ? "Search files or enter a URL"
                        : onOpenBrowser ? "Enter a URL" : "Search workspace files"} />
                  </form>
                {invalidAddressTab === tab.id ? <p role="alert" className="desktop-sidebar-browser-input-error">
                  Enter an HTTP or HTTPS address.
                </p> : null}
                <div className="desktop-sidebar-tools" aria-label="Open a workspace tool">
                  {tools.map(({ id, title, Icon }) => (
                    <button key={id} type="button" disabled={!actions[id]} onClick={() => {
                      const input = launcherSearch.current?.value.trim();
                      if (id === "browser" && onOpenBrowser && input) launchBrowser(input, tab.id);
                      else actions[id]?.();
                    }}
                      title={actions[id] ? undefined : `${title} is unavailable`}>
                      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
                      {title}
                    </button>
                  ))}
                </div>
                {onOpenAgent && <DesktopLocalAgents onOpen={onOpenAgent} />}
              </div>
            ) : children(tab, active)}
          </div>
        );
      })}
    </aside>
  );
}
