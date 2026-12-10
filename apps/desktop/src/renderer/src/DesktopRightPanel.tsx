import { PanelBottom, SquareTerminal } from "lucide-react";
import type { ChatImageAttachmentDraftBinding } from "@legioncode/client-ui";
import type { BrowserDraftBinding } from "./DesktopBrowserDraft";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { LocalWorkspaceGrant, ThreadId } from "@repo/platform-protocol";
import type { DesktopReviewSelection } from "./DesktopReview";
import { DesktopBrowserPanel } from "./DesktopBrowserPanel";
import { DesktopSidebarFrame } from "./DesktopSidebarFrame";
import { useDesktopSidebarTabs } from "./useDesktopSidebarTabs";
import { LOCAL_TERMINAL_LIMIT } from "../../shared/desktop-terminal";

const DesktopTerminalPanel = lazy(async () => ({
  default: (await import("./DesktopTerminalPanel")).DesktopTerminalPanel,
}));

export interface DesktopRightPanelControls {
  isReviewVisible?: boolean;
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

export interface DesktopRightPanelProps {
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
  workspace, threadId, review, files, browserDraft, browserImageDraft, filesUnavailableReason, visible, onClose, onShow, onResize, changesRequestId = 0,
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
    useDesktopSidebarTabs(changesRequestId !== 0 || Boolean(matchingReview?.selection));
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
  const terminalCount = useRef(0);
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
  const canOpenTerminal = workspaceReady && tabs.filter((tab) => tab.kind === "terminal").length < LOCAL_TERMINAL_LIMIT;
  const openTerminal = canOpenTerminal ? () => {
    const index = ++terminalCount.current;
    openTool({ id: crypto.randomUUID(), kind: "terminal", title: index === 1 ? "Terminal" : `Terminal ${index}` });
  } : undefined;
  const viewingFiles = activeId === "files";
  const controls: DesktopRightPanelControls = {
    isReviewVisible: visible && activeId === "changes",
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
      tabs={tabs.map((tab) => tab.kind === "files" && selectedPath
        ? { ...tab, title: selectedPath.split("/").at(-1) ?? "Files" }
        : tab)}
      activeId={activeId}
      dockedTabId={dockedTerminal}
      onSelectTab={selectSidebarTab}
      onAddTab={addTab}
      onCloseTab={(id) => {
        if (id === dockedTerminal) setDockedTerminal(null);
        if (id === "files") {
          setSelectedPath(null);
          setFileQuery("");
        }
        closeTab(id);
      }}
      visible={visible}
      onClose={onClose}
      onResize={onResize}
      onSearchFiles={matchingFiles ? (query) => { setFileQuery(query); openFiles(); } : undefined}
      onOpenBrowser={openBrowser}
      actions={{ browser: openBrowser, terminal: openTerminal, files: openFiles, changes: openChanges }}
    >
      {(tab, active) => {
        if (tab.kind === "browser") return <DesktopBrowserPanel id={tab.id} initialUrl={tab.initialUrl}
          active={active && visible} floating={floatingId === tab.id}
          onFloat={() => { floatBrowser(tab.id); onClose(); }}
          onDock={() => { selectTab(tab.id); onShow(); }}
          onHideFloating={hideFloatingBrowser}
          onTitle={renameTab} browserDraft={browserDraft} browserImageDraft={browserImageDraft} />;
        if (tab.kind === "terminal" && workspaceReady) {
          const docked = tab.id === dockedTerminal;
          const dockLabel = docked ? "Move terminal to tab" : "Dock terminal below workspace tools";
          return <div className="desktop-terminal-group">
            <div className="desktop-terminal-toolbar">
              <span>{tab.title}</span>
              <button type="button" className="desktop-sidebar-tab-action" aria-label={dockLabel}
                title={dockLabel} onClick={() => toggleTerminalDock(tab.id)}>
                {docked ? <SquareTerminal size={15} /> : <PanelBottom size={15} />}
              </button>
            </div>
            <div className="desktop-terminal-panes">
              <Suspense fallback={status("Loading terminal…")}>
                <DesktopTerminalPanel workspace={workspace} />
              </Suspense>
            </div>
          </div>;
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
