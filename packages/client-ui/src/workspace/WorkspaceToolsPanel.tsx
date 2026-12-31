import { useSubagentWorkspace } from "../conversation/workflow/SubagentWorkspace.js";
import { activityCounts } from "../conversation/workflow/SubagentActivity.js";
import { SubagentPanel } from "../conversation/workflow/SubagentPanel.js";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { InspectionContext } from "./CloudInspection.js";
import { Resizer } from "./Resizer.js";
import { WorkspaceLauncher, useLauncherShortcuts, type LauncherActions, type LauncherBrowser } from "./WorkspaceLauncher.js";
import { Bot, Settings, FileDiff, FileText, FolderOpen, Link2, Layers, Globe2, Maximize2, Minimize2, PanelRight, Plus, SquareTerminal, X } from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
const tabIcons = { subagents: Bot, environment: Settings, file: FileText, diff: FileDiff, context: Layers, sources: Link2, new: Plus, terminal: SquareTerminal, files: FolderOpen, changes: FileDiff, browser: Globe2 };

export type WorkspaceToolTab = { id: string; title: string; kind: keyof typeof tabIcons };

export interface WorkspaceToolsPanelProps<T extends WorkspaceToolTab> {
  panelRef?: RefObject<HTMLElement | null>;
  className?: string;
  notice?: ReactNode;
  launcherFooter?: ReactNode;
  browser?: LauncherBrowser;
  tabs: readonly T[];
  activeId: string;
  dockedTabId?: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onAddTab: () => void;
  onResize?: (width: number) => void;
  onClose?: () => void;
  onSearchFiles?: (query: string) => void;
  actions: LauncherActions;
  visible?: boolean;
  children: (tab: T, active: boolean) => ReactNode;
}

export function WorkspaceToolsPanel<T extends WorkspaceToolTab>({
  tabs, activeId, dockedTabId, onSelectTab, onCloseTab, onAddTab, onResize, onClose, onSearchFiles,
  actions, visible = true, children, panelRef, className, notice, launcherFooter, browser,
}: WorkspaceToolsPanelProps<T>) {
  const environment = useContext(EnvironmentTabContext);
  const inspector = useContext(InspectionContext);
  const setEnvironmentVisible = environment?.setVisible;
  const environmentVisible = visible && tabs.some(tab => tab.id === activeId && tab.kind === "environment");
  useEffect(() => {
    setEnvironmentVisible?.(environmentVisible);
    return () => setEnvironmentVisible?.(false);
  }, [setEnvironmentVisible, environmentVisible]);
  const [opening, setOpening] = useState(false);
  const [launchError, setLaunchError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [dockHeight, setDockHeight] = useState(260);
  const shortcutScope = JSON.stringify([environment?.project.scopeKey, environment?.project.workspaceId, inspector?.sessionId]);
  const shortcuts = useLauncherShortcuts(shortcutScope);
  const ownPanel = useRef<HTMLElement>(null);
  const panel = panelRef ?? ownPanel;
  const tablist = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const agents = useSubagentWorkspace()?.agents;
  const workerSummary = agents?.length && tabs.some(tab => tab.kind === "subagents")
    ? activityCounts(agents).summary : undefined;
  const activeTabId = baseId + "-tab-" + activeId;

  useEffect(() => {
    if (!visible) {
      setExpanded(false);
      return;
    }
    const active = document.getElementById(activeTabId);
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId, visible]);

  const latest = useRef({ activeId, inspector, environment });
  latest.current = { activeId, inspector, environment };
  async function openEnvironment() {
    const existing = tabs.find(tab => tab.kind === "environment");
    if (existing) return onSelectTab(existing.id);
    if (!environment) return;
    setLaunchError("");
    if (!inspector?.sessionId) {
      environment.open({ useProjectDefault: true });
      return;
    }
    const stillCurrent = () => latest.current.activeId === activeId &&
      latest.current.inspector?.inspect === inspector.inspect &&
      latest.current.environment?.project.scopeKey === environment.project.scopeKey;
    setOpening(true);
    try {
      const data = await inspector.inspect({ kind: "describe", details: true });
      if (!stillCurrent()) return;
      if (data.kind !== "describe") throw new Error("Missing environment snapshot");
      environment.open({
        setupChat: Boolean(data.setupEnvironmentId), setupId: data.setupEnvironmentId ?? data.environmentId, name: data.name,
        pin: data.snapshotId ? { sessionId: inspector.sessionId, snapshotId: data.snapshotId } : undefined,
        useProjectDefault: !data.snapshotId && inspector.preview,
      });
    } catch {
      if (stillCurrent()) setLaunchError("Could not read the chat environment. Try again.");
    } finally {
      setOpening(false);
    }
  }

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
            const label = tab.kind === "subagents" && workerSummary ? tab.title + " · " + workerSummary : tab.title;
            const active = tab.id === activeId;
            const tabId = baseId + "-tab-" + tab.id;
            return (
              <div key={tab.id} className="lc-sidebar-tab" data-kind={tab.kind} data-active={active}>
                <button type="button" role="tab" className="lc-sidebar-tab-label"
                  id={tabId} aria-controls={baseId + "-panel-" + tab.id} aria-selected={active}
                  tabIndex={active ? 0 : -1} title={label} aria-label={tab.kind === "subagents" ? label : undefined} onClick={() => onSelectTab(tab.id)}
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
            {tab.kind === "subagents" ? <SubagentPanel visible={visible && active} /> : tab.kind === "new" ? active && (
              <WorkspaceLauncher key={shortcutScope} shortcuts={shortcuts} visible={visible} actions={actions}
                browser={browser} onSearchFiles={onSearchFiles} environment={environment ? { opening, open: openEnvironment } : undefined}>
                {launchError && <p role="alert" className="text-zinc-400">{launchError}</p>}
                {launcherFooter}
              </WorkspaceLauncher>
            ) : children(tab, active)}
          </div>
        );
      })}
    </aside>
  );
}
