import { Resizer } from "@legioncode/client-ui";
import { FileDiff, FolderOpen, Globe2, Maximize2, Minimize2, PanelRight, Plus, Search, SquareTerminal, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { DesktopSidebarTab } from "./useDesktopSidebarTabs";

const tools = [
  { id: "browser", title: "Browser", Icon: Globe2 },
  { id: "terminal", title: "Terminal", Icon: SquareTerminal },
  { id: "files", title: "Files", Icon: FolderOpen },
  { id: "changes", title: "Changes", Icon: FileDiff },
] as const;
const tabIcons = { new: Plus, terminal: SquareTerminal, files: FolderOpen, changes: FileDiff };

export type DesktopSidebarTools = Partial<Record<(typeof tools)[number]["id"], () => void>>;

export function DesktopSidebarFrame({
  tabs, activeId, onSelectTab, onCloseTab, onAddTab, onResize, onClose, onSearchFiles, actions, visible = true, children,
}: {
  tabs: readonly DesktopSidebarTab[];
  activeId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onAddTab: () => void;
  onResize?: (width: number) => void;
  onClose?: () => void;
  onSearchFiles?: (query: string) => void;
  actions: DesktopSidebarTools;
  visible?: boolean;
  children: (tab: DesktopSidebarTab, active: boolean) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const activeTabId = baseId + "-tab-" + activeId;

  useEffect(() => {
    if (!visible) return;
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
        <div ref={tablist} role="tablist" aria-label="Right sidebar tabs" className="desktop-sidebar-tabs"
          style={{ "--desktop-sidebar-tab-count": tabs.length } as CSSProperties}>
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
                    if (active) requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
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
              title="Close right sidebar" onClick={() => { setExpanded(false); onClose(); }}>
              <PanelRight size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <div key={tab.id} className="desktop-sidebar-tab-panel" role="tabpanel"
            id={baseId + "-panel-" + tab.id} aria-labelledby={baseId + "-tab-" + tab.id} hidden={!active}>
            {tab.kind === "new" ? active && (
              <div className="desktop-sidebar-launcher">
                <form className="desktop-sidebar-search" onSubmit={(event) => {
                    event.preventDefault();
                    const query = new FormData(event.currentTarget).get("query");
                    if (typeof query === "string") onSearchFiles?.(query.trim());
                  }}>
                    <Search size={15} strokeWidth={1.65} aria-hidden="true" />
                    <input type="search" name="query" aria-label="Search workspace files" disabled={!onSearchFiles}
                      placeholder="Search workspace files" />
                  </form>
                <div className="desktop-sidebar-tools" aria-label="Open a workspace tool">
                  {tools.map(({ id, title, Icon }) => (
                    <button key={id} type="button" disabled={!actions[id]} onClick={actions[id]}
                      title={actions[id] ? undefined : `${title} is unavailable`}>
                      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
                      {title}
                    </button>
                  ))}
                </div>
              </div>
            ) : children(tab, active)}
          </div>
        );
      })}
    </aside>
  );
}
