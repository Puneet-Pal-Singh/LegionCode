import { useContext } from "react";
import { MessageCirclePlus, Monitor } from "lucide-react";
import { InspectionContext } from "./CloudInspection.js";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { OpenCloudDraft } from "../harness/CloudAgentProvider.js";
import { Resizer } from "./Resizer.js";
import { Settings, FileDiff, FileText, FolderOpen, Images, Layers, Globe2, Maximize2, Minimize2, PanelRight, Plus, Search, SquareTerminal, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
const tools = [
  { id: "browser", title: "Browser", Icon: Globe2 },
  { id: "terminal", title: "Terminal", Icon: SquareTerminal },
  { id: "files", title: "Files", Icon: FolderOpen },
  { id: "changes", title: "Changes", Icon: FileDiff },
] as const;
const tabIcons = { environment: Settings, file: FileText, diff: FileDiff, context: Layers, sources: Images, new: Plus, terminal: SquareTerminal, files: FolderOpen, changes: FileDiff, browser: Globe2 };

export type WorkspaceToolTab = { id: string; title: string; kind: keyof typeof tabIcons };

type WorkspaceTools = Partial<Record<(typeof tools)[number]["id"], () => void>>;

export interface WorkspaceToolsPanelProps<T extends WorkspaceToolTab> {
  panelRef?: RefObject<HTMLElement | null>;
  className?: string;
  notice?: ReactNode;
  launcherFooter?: ReactNode;
  browser?: {
    isAddress: (input: string) => boolean;
    open: (input: string) => boolean;
  };
  tabs: readonly T[];
  activeId: string;
  dockedTabId?: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onAddTab: () => void;
  onResize?: (width: number) => void;
  onClose?: () => void;
  onSearchFiles?: (query: string) => void;
  actions: WorkspaceTools;
  visible?: boolean;
  children: (tab: T, active: boolean) => ReactNode;
}

export function WorkspaceToolsPanel<T extends WorkspaceToolTab>({
  tabs, activeId, dockedTabId, onSelectTab, onCloseTab, onAddTab, onResize, onClose, onSearchFiles,
  actions, visible = true, children, panelRef, className, notice, launcherFooter, browser,
}: WorkspaceToolsPanelProps<T>) {
  const environment = useContext(EnvironmentTabContext);
  const inspector = useContext(InspectionContext);
  const chat = useContext(OpenCloudDraft);
  const [launchError, setLaunchError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [dockHeight, setDockHeight] = useState(260);
  const [invalidAddressTab, setInvalidAddressTab] = useState<string | null>(null);
  const launcherSearch = useRef<HTMLInputElement>(null);
  const ownPanel = useRef<HTMLElement>(null);
  const panel = panelRef ?? ownPanel;
  const tablist = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const latest = useRef(inspector);
  latest.current = inspector;
  async function openEnvironment() {
    setLaunchError("");
    if (!inspector?.sessionId) { environment?.open({ useProjectDefault: true }); return; }
    try {
      const data = await inspector.inspect({ kind: "describe", details: true });
      if (latest.current?.inspect !== inspector.inspect || data.kind !== "describe") return;
      environment?.open({ setupId: data.environmentId ?? data.setupEnvironmentId, name: data.name,
        pin: data.snapshotId ? { sessionId: inspector.sessionId, snapshotId: data.snapshotId } : undefined,
        useProjectDefault: !data.snapshotId && inspector.preview });
    } catch {
      if (latest.current?.inspect === inspector.inspect) {
        setLaunchError("Could not read the chat snapshot. Showing your environment list.");
        environment?.open({ useProjectDefault: false });
      }
    }
  }
  const activeTabId = baseId + "-tab-" + activeId;

  useEffect(() => {
    if (!visible) {
      setExpanded(false);
      return;
    }
    const active = document.getElementById(activeTabId);
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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
    if (!browser?.open(input)) setInvalidAddressTab(tabId);
  };

  return (
    <aside ref={panel} className={`lc-sidebar-panel ${className ?? ""}`} data-expanded={expanded && visible} aria-label="Workspace tools"
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
      }}>
      {!expanded && onResize ? (
        <Resizer side="right" onResize={(delta) => {
          // The frame width includes its divider. Measuring the inner panel loses
          // a pixel on every mousemove and can cancel a slow drag entirely.
          const rail = panel.current?.closest<HTMLElement>(".lc-workspace-right-panel");
          if (rail) onResize(rail.offsetWidth + delta);
        }} />
      ) : null}
      <header className="lc-sidebar-tab-bar">
        <div ref={tablist} role="tablist" aria-label="Right sidebar tabs" className="lc-sidebar-tabs">
          {tabs.map((tab, index) => {
            const Icon = tabIcons[tab.kind];
            const active = tab.id === activeId;
            const tabId = baseId + "-tab-" + tab.id;
            return (
              <div key={tab.id} className="lc-sidebar-tab" data-kind={tab.kind} data-active={active}>
                <button type="button" role="tab" className="lc-sidebar-tab-label"
                  id={tabId} aria-controls={baseId + "-panel-" + tab.id} aria-selected={active}
                  tabIndex={active ? 0 : -1} title={tab.title} onClick={() => onSelectTab(tab.id)}
                  onKeyDown={(event) => onTabKey(event, index)}>
                  <Icon size={14} strokeWidth={1.65} aria-hidden="true" />
                  <span>{tab.title}</span>
                </button>
                <button type="button" className="lc-sidebar-tab-close"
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
        <button type="button" className="lc-sidebar-tab-action" aria-label="Add sidebar tab" title="Add tab"
          onClick={() => {
            onAddTab();
            requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
          }}>
          <Plus size={16} aria-hidden="true" />
        </button>
        <div className="lc-sidebar-window-actions">
          <button type="button" className="lc-sidebar-tab-action"
            aria-label={expanded ? "Restore sidebar size" : "Expand right sidebar"}
            title={expanded ? "Restore sidebar size" : "Expand sidebar"}
            onClick={() => setExpanded((value) => !value)}>
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          {onClose ? (
            <button type="button" className="lc-sidebar-tab-action" aria-label="Close right sidebar"
              title="Close right sidebar" onClick={onClose}>
              <PanelRight size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>
      {notice}
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        const docked = !active && tab.id === dockedTabId;
        return (
          <div key={tab.id} className="lc-sidebar-tab-panel" role="tabpanel"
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
              <div className="lc-sidebar-launcher">
                <form className="lc-sidebar-search" onSubmit={(event) => {
                    event.preventDefault();
                    const query = new FormData(event.currentTarget).get("query");
                    if (typeof query !== "string") return;
                    const value = query.trim();
                    if (browser && (browser.isAddress(value) || !onSearchFiles)) {
                      if (value) launchBrowser(value, tab.id);
                    } else {
                      onSearchFiles?.(value);
                    }
                  }}>
                    <Search size={15} strokeWidth={1.65} aria-hidden="true" />
                    <input ref={launcherSearch} type="search" name="query" disabled={!onSearchFiles && !browser}
                      aria-label={onSearchFiles && browser ? "Search files or enter a URL"
                        : browser ? "Enter a URL" : "Search workspace files"}
                      aria-invalid={invalidAddressTab === tab.id}
                      onChange={() => setInvalidAddressTab(null)}
                      placeholder={onSearchFiles && browser ? "Search files or enter a URL"
                        : browser ? "Enter a URL" : "Search workspace files"} />
                  </form>
                {invalidAddressTab === tab.id ? <p role="alert" className="text-zinc-400">
                  Enter an HTTP or HTTPS address.
                </p> : null}
                {launchError && <p role="alert">{launchError}</p>}
                {environment && <span className="text-sm text-zinc-400">Open</span>}
                <div data-cloud={environment ? "true" : undefined} className="lc-sidebar-tools" aria-label="Open a workspace tool">
                  {environment && <>
                    <button type="button" disabled={!chat} title="Start a separate Cloud agent draft" onClick={() => chat?.(undefined, [])}>
                      <MessageCirclePlus size={17}/>Side chat</button>
                    <button type="button" disabled={!inspector} onClick={() => inspector?.show(null, "Terminal")}><SquareTerminal size={17}/>Terminal</button>
                    <button type="button" disabled={!inspector} onClick={() => inspector?.show(null, "Desktop")}><Monitor size={17}/>Desktop</button>
                    <button type="button" onClick={() => void openEnvironment()}><Settings size={17}/>Cloud environment</button>
                  </>}
                  {tools.filter(tool => !environment || (tool.id !== "terminal" && actions[tool.id])).map(({ id, title, Icon }) => (
                    <button key={id} type="button" disabled={!actions[id]} onClick={() => {
                      const input = launcherSearch.current?.value.trim();
                      if (id === "browser" && browser && input) launchBrowser(input, tab.id);
                      else actions[id]?.();
                    }}
                      title={actions[id] ? undefined : `${title} is unavailable`}>
                      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
                      {title}
                    </button>
                  ))}
                </div>
                {launcherFooter}
              </div>
            ) : children(tab, active)}
          </div>
        );
      })}
    </aside>
  );
}
