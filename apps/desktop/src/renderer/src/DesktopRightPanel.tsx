import { useEnvironmentTab, readDevicePreferences, harnessLabels, type ChatImageAttachmentDraftBinding } from "@legioncode/client-ui";
import type { BrowserDraftBinding, ReviewDraftBinding } from "./DesktopBrowserDraft";
import { lazy, Suspense, useEffect, useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import type { HarnessKind, LocalWorkspaceGrant, ThreadId } from "@repo/platform-protocol";
import type { DesktopReviewSelection } from "./DesktopReview";
import { DesktopBrowserPanel } from "./DesktopBrowserPanel";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import { DesktopSidebarFrame } from "./DesktopSidebarFrame";
import { useDesktopSidebarTabs, type LocalAgentTab } from "./useDesktopSidebarTabs";
import { LOCAL_TERMINAL_LIMIT, TerminalModelSchema } from "../../shared/desktop-terminal";
import { replaceTerminalPane, terminalPaneCount, type TerminalPanes } from "./desktop-terminal-panes";

const DesktopTerminalGroup = lazy(async () => ({
  default: (await import("./DesktopTerminalGroup")).DesktopTerminalGroup,
}));

export interface DesktopRightPanelControls {
  isReviewVisible?: boolean;
  reviewDraft?: ReviewDraftBinding;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  isChangesOpen: boolean;
  onToggleChanges: () => void;
  fileFilter?: { query: string; onChange: (query: string) => void };
  isFilesOpen: boolean;
  onToggleFiles: () => void;
}

export interface DesktopRightPanelReview {
  scope: Pick<
    LocalWorkspaceGrant,
    "workspaceId" | "grantedAt" | "readiness"
  > & { threadId: ThreadId | null };
  selection: DesktopReviewSelection | null;
  /** Main supplies explicit saved Turn and live workspace SDK adapters. */
  content: (controls: DesktopRightPanelControls) => ReactNode;
}

export type OpenLocalAgent = (kind: HarnessKind, model?: LocalAgentTab["model"], draft?: string, append?: LocalAgentTab["append"], setup?: LocalAgentTab["setup"]) => boolean;

export interface DesktopRightPanelProps {
  agentLauncher?: Ref<OpenLocalAgent>;
  browserDraft: BrowserDraftBinding;
  browserImageDraft?: ChatImageAttachmentDraftBinding;
  workspace: Pick<
    LocalWorkspaceGrant,
    "workspaceId" | "displayName" | "readiness" | "grantedAt"
  > | null;
  threadId: ThreadId | null;
  review: DesktopRightPanelReview | null;
  files?: Pick<
    LocalWorkspaceGrant,
    "workspaceId" | "grantedAt" | "readiness"
  > & {
    content: (controls: DesktopRightPanelControls) => ReactNode;
  };
  filesUnavailableReason: string;
  visible: boolean;
  onClose: () => void;
  onShow: () => void;
  onResize?: (width: number) => void;
  changesRequestId?: number;
}

/** The sidebar owns presentation state. Its adapters own file and diff reads. */
export function DesktopRightPanel(props: DesktopRightPanelProps) {
  return <ScopedRightPanel key={JSON.stringify([
    props.workspace?.workspaceId,
    props.workspace?.grantedAt,
    props.workspace?.readiness,
  ])} {...props} />;
}

function ScopedRightPanel({
  workspace, agentLauncher, threadId, review, files, browserDraft, browserImageDraft, filesUnavailableReason, visible, onClose, onShow, onResize, changesRequestId = 0,
}: DesktopRightPanelProps) {
  const workspaceReady = workspace?.readiness === "ready";
  const matchingReview = workspaceReady && review &&
    review.scope.workspaceId === workspace.workspaceId &&
    review.scope.threadId === threadId &&
    review.scope.grantedAt === workspace.grantedAt &&
    review.scope.readiness === workspace.readiness &&
    (!review.selection ||
      (review.selection.workspaceId === workspace.workspaceId && review.selection.threadId === threadId))
    ? review : null;
  const matchingFiles = workspaceReady && files &&
    files.workspaceId === workspace.workspaceId &&
    files.grantedAt === workspace.grantedAt &&
    files.readiness === workspace.readiness
    ? files : null;

  const { tabs, activeId, selectTab, addTab, closeTab, openTool, openChanges, openBrowser, renameTab, floatingId, floatBrowser, hideFloatingBrowser } =
    useDesktopSidebarTabs(onShow, changesRequestId !== 0 || Boolean(matchingReview?.selection));
  const { environmentGuard } = useProjectNavigation();
  const environment = useEnvironmentTab(openTool, environmentGuard);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState("");
  const [filesOpen, setFilesOpen] = useState(true);
  const [changesOpen, setChangesOpen] = useState(true);

  useEffect(() => {
    if (changesRequestId === 0) return;
    openChanges();
  }, [changesRequestId, openChanges]);
  function openFiles() {
    openTool({ id: "files", kind: "files", title: "Files" });
    setFilesOpen(true);
  }

  const [dockedTerminal, setDockedTerminal] = useState<string | null>(null);
  const [terminalGroups, setTerminalGroups] = useState<Record<string, TerminalPanes>>({});
  const selectSidebarTab = (id: string) => {
    if (id === dockedTerminal) setDockedTerminal(null);
    selectTab(id);
  };
  const toggleTerminalDock = (id: string) => {
    if (dockedTerminal === id) {
      setDockedTerminal(null);
      selectTab(id);
      return;
    }
    setDockedTerminal(id);
    const background = tabs.find((tab) => tab.kind === "changes" || tab.kind === "files" || tab.kind === "browser");
    if (background) selectTab(background.id);
    else openChanges();
  };
  const terminalTabs = tabs.filter((tab) => tab.kind === "terminal");
  const terminals = terminalTabs.reduce((count, tab) =>
    count + terminalPaneCount(terminalGroups[tab.id] ?? tab.id), 0);
  const canOpenTerminal = workspaceReady && terminals < LOCAL_TERMINAL_LIMIT;
  const openAgent: OpenLocalAgent = (kind, model, draft, append, setup) => {
    if (!canOpenTerminal) return false;
    if (!setup && (kind === "claude" || kind === "antigravity")) {
      const prefs = readDevicePreferences();
      if (!prefs[`${kind}LocalEnabled`]) return false;
      const modelId = prefs[`${kind}LocalModel`];
      if (!model && modelId) {
        const configured = TerminalModelSchema.safeParse({ modelId });
        if (!configured.success) return false;
        model = configured.data;
      }
    }
    openTool({ id: crypto.randomUUID(), kind: "terminal", title: harnessLabels[kind], agent: { kind, model, draft, append, setup } });
    onShow();
    return true;
  };
  useImperativeHandle(agentLauncher, () => openAgent);
  const closeSidebarTab = (id: string) => {
    if (id === dockedTerminal) setDockedTerminal(null);
    if (terminalGroups[id]) {
      setTerminalGroups((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    if (id === "files") {
      setSelectedPath(null);
      setFileQuery("");
    }
    environment.close(id, closeTab);
  };
  const openTerminal = canOpenTerminal ? () => {
    openTool({ id: crypto.randomUUID(), kind: "terminal", title: "Terminal" });
  } : undefined;
  const visibleTabs = tabs.map((tab) => {
    if (tab.kind === "files" && selectedPath) return { ...tab, title: selectedPath.split("/").at(-1) ?? "Files" };
    if (tab.kind === "terminal" && !tab.agent && terminalTabs.length > 1) {
      return { ...tab, title: `Terminal ${terminalTabs.indexOf(tab) + 1}` };
    }
    return tab;
  });
  const viewingFiles = activeId === "files";
  const controls: DesktopRightPanelControls = {
    isReviewVisible: visible && activeId === "changes",
    reviewDraft: matchingReview ? browserDraft : undefined,
    selectedPath,
    onSelectFile: (path) => {
      if (viewingFiles) setSelectedPath(path);
    },
    fileFilter: { query: fileQuery, onChange: setFileQuery },
    isChangesOpen: changesOpen,
    onToggleChanges: () => setChangesOpen((open) => !open),
    isFilesOpen: viewingFiles && filesOpen,
    onToggleFiles: () => setFilesOpen((open) => !open),
  };
  const status = (message: string) => <p role="status" className="p-4 text-sm text-zinc-400">{message}</p>;
  const workspaceStatus = !workspace
    ? "Choose a project to use workspace tools."
    : !workspaceReady ? "Restore workspace access to use workspace tools." : null;

  return (
    <DesktopSidebarFrame
      tabs={visibleTabs}
      activeId={activeId}
      dockedTabId={dockedTerminal}
      onSelectTab={selectSidebarTab}
      onAddTab={addTab}
      onCloseTab={closeSidebarTab}
      visible={visible}
      onClose={onClose}
      onResize={onResize}
      onSearchFiles={matchingFiles ? (query) => { setFileQuery(query); openFiles(); } : undefined}
      onShow={onShow}
      onOpenBrowser={openBrowser}
      onOpenAgent={canOpenTerminal ? openAgent : undefined}
      actions={{ browser: openBrowser, terminal: openTerminal, files: openFiles, changes: openChanges }}
    >
      {(tab, active) => {
        if (tab.kind === "environment") return environment.content;
        if (tab.kind === "browser") return <DesktopBrowserPanel id={tab.id} initialUrl={tab.initialUrl}
          active={active && visible} floating={floatingId === tab.id}
          onFloat={() => { floatBrowser(tab.id); onClose(); }}
          onDock={() => { selectTab(tab.id); onShow(); }}
          onHideFloating={hideFloatingBrowser}
          onTitle={renameTab} browserDraft={browserDraft} browserImageDraft={browserImageDraft} />;
        if (tab.kind === "terminal" && workspaceReady) {
          const panes = terminalGroups[tab.id] ?? tab.id;
          return <Suspense fallback={status("Loading terminal…")}>
            <DesktopTerminalGroup launch={openAgent} workspace={workspace} panes={panes}
              agentPane={tab.agent && { id: tab.id, agent: tab.agent }}
              docked={tab.id === dockedTerminal} canSplit={canOpenTerminal} onDock={() => toggleTerminalDock(tab.id)}
              onSplit={(id, direction) => {
                if (!canOpenTerminal) return;
                const next = replaceTerminalPane(panes, id, { direction, first: id, second: crypto.randomUUID() });
                if (next) setTerminalGroups((current) => ({ ...current, [tab.id]: next }));
              }}
              onClose={(id) => {
                const next = replaceTerminalPane(panes, id, null);
                if (next) setTerminalGroups((current) => ({ ...current, [tab.id]: next }));
                else closeSidebarTab(tab.id);
              }} />
          </Suspense>;
        }
        if (tab.kind === "files") {
          return matchingFiles?.content(controls) ?? status(workspaceStatus ?? filesUnavailableReason);
        }
        if (tab.kind === "changes") {
          return matchingReview ? (
            <div className="h-full min-h-0" key={threadId}>
              {matchingReview.content(controls)}
            </div>
          ) : status(workspaceStatus ?? "Changes are unavailable for this project.");
        }
        return null;
      }}
    </DesktopSidebarFrame>
  );
}
