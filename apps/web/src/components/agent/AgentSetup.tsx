import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useImperativeHandle,
  type Ref,
  type Dispatch,
  type SetStateAction,
} from "react";
import { DEFAULT_RUN_MODE, type ProductMode, type RunMode } from "@repo/shared-types";
import { motion } from "framer-motion";
import { useGitHub } from "../github/GitHubContextProvider";
import { useRunContext } from "../../hooks/useRunContext.js";
import { useWorkspaceState } from "../layout/workspace/useWorkspaceState";
import { SidebarHeader } from "../layout/workspace/SidebarHeader";
import { useWorkspaceViewport } from "../../hooks/useWorkspaceViewport";
import { SidebarContent } from "../layout/workspace/SidebarContent";
import { useGitHubTree } from "../layout/workspace/useGitHubTree";
import { useFileLoader } from "../layout/workspace/useFileLoader";
import { Resizer } from "../ui/Resizer";
import type { FileExplorerHandle } from "../FileExplorer";
import {
  ConversationHero,
  useChatImageAttachmentDraft,
  type ChatSubmitAttachments,
  type ComposerWorkspaceBarProps,
} from "@legioncode/client-ui";
import { WebChatInputBar } from "../chat/WebChatInputBar";
import { ChatBranchSelector } from "../chat/ChatBranchSelector";
import { WebComposerWorkspaceBar } from "../chat/WebComposerWorkspaceBar";
import { GitReviewDialog } from "../git/GitReviewDialog";
import { GitReviewProvider } from "../git/GitReviewContext";
import { ProjectChooser } from "./ProjectChooser";
import type { AgentSetupDraft, AgentSetupDraftReader } from "./setupDraft";

interface AgentSetupProps {
  initialDraft?: AgentSetupDraft;
  draftRef?: Ref<AgentSetupDraftReader>;
  sessionId: string;
  productMode: ProductMode;
  onProductModeChange: (mode: ProductMode) => void;
  isRightSidebarOpen?: boolean;
  rightSidebarWidth: number;
  setRightSidebarWidth: Dispatch<SetStateAction<number>>;
  onCloseRightSidebar: () => void;
  mode?: RunMode;
  onModeChange?: (mode: RunMode) => void;
  requiresRepository?: boolean;
  reviewSidebarFocusRequest?: number;
  onStart: (config: {
    repo: string;
    branch: string;
    task: string;
    mode: RunMode;
    productMode: ProductMode;
    attachments?: ChatSubmitAttachments;
  }) => void | Promise<void>;
  onRepoClick?: (draft?: AgentSetupDraft) => void;
  projects?: readonly string[];
  onProjectSelect?: (project: string, draft: AgentSetupDraft) => void;
  onNoProject?: (draft: AgentSetupDraft) => void;
  onBranchSelect?: (branch: string) => void | Promise<void>;
}

export function AgentSetup({
  sessionId,
  productMode,
  onProductModeChange,
  initialDraft,
  draftRef,
  isRightSidebarOpen = false,
  rightSidebarWidth: sidebarWidth,
  setRightSidebarWidth: setSidebarWidth,
  onCloseRightSidebar,
  mode: sessionMode,
  onModeChange,
  requiresRepository = false,
  reviewSidebarFocusRequest = 0,
  onStart,
  onRepoClick,
  projects = [],
  onProjectSelect,
  onBranchSelect,
  onNoProject,
}: AgentSetupProps) {
  const { repo, branch } = useGitHub();
  const { runId } = useRunContext();
  const [setupMode, setSetupMode] = useState<RunMode>(DEFAULT_RUN_MODE);
  const mode = sessionMode ?? setupMode;
  const starting = useRef(false);
  const [task, setTask] = useState(initialDraft?.task ?? "");
  const imageDraft = useChatImageAttachmentDraft(
    true,
    initialDraft?.imageAttachments,
  );
  const currentDraft = useCallback(
    (): AgentSetupDraft => ({
      task,
      imageAttachments: imageDraft.attachments,
      productMode,
    }),
    [task, imageDraft.attachments, productMode],
  );
  useImperativeHandle(draftRef, () => ({ getDraft: currentDraft }), [
    currentDraft,
  ]);
  const [isGitReviewOpen, setIsGitReviewOpen] = useState(false);
  const previousReviewFocusRequestRef = useRef(reviewSidebarFocusRequest);
  const explorerRef = useRef<FileExplorerHandle>(null);
  const activeRunId = runId ?? "";
  const {
    activeTab,
    setActiveTab,
    contentTabs,
    activeContentTabId,
    selectContentTab,
    closeContentTab,
    openFilesTab,
    isResizing,
    setIsResizing,
    selectedFile,
    selectedDiff,
    openFileTab,
    isViewingContent,
    setIsViewingContent,
    isLoadingContent,
    setIsLoadingContent,
    contentError,
    setContentError,
  } = useWorkspaceState();
  const { isCompact, isMobile } = useWorkspaceViewport();
  const renderedSidebarWidth = isMobile
    ? "100vw"
    : isCompact
      ? "min(560px, 86vw)"
      : sidebarWidth;
  const {
    repoTree,
    isLoadingTree,
    repoTreeError,
    retryRepoTree,
    repo: githubRepo,
    branch: githubBranch,
    isGitHubLoaded,
  } = useGitHubTree();
  const handleOpenFileTab = useCallback(
    (file: { path: string; content: string }) => {
      openFileTab(file);
      setActiveTab("review");
    },
    [openFileTab, setActiveTab],
  );
  const toggleChangesPanel = useCallback(() => {
    setIsViewingContent(false);
    setActiveTab((current) => (current === "changes" ? "review" : "changes"));
  }, [setActiveTab, setIsViewingContent]);
  const { handleFileClick, handleGitHubFileSelect } = useFileLoader({
    sessionId,
    runId: activeRunId,
    setIsLoadingContent,
    setContentError,
    openFileTab: handleOpenFileTab,
  });

  const hasRepositoryContext = Boolean(repo?.full_name);
  const missingRepository = requiresRepository && !hasRepositoryContext;

  const handleSidebarDiffSelected = useCallback(() => {
    setActiveTab("review");
    setIsViewingContent(false);
  }, [setActiveTab, setIsViewingContent]);

  useEffect(() => {
    if (previousReviewFocusRequestRef.current === reviewSidebarFocusRequest) {
      return;
    }

    previousReviewFocusRequestRef.current = reviewSidebarFocusRequest;
    setActiveTab("review");
    setIsViewingContent(false);
  }, [reviewSidebarFocusRequest, setActiveTab, setIsViewingContent]);

  const submit = async (attachments?: ChatSubmitAttachments) => {
    if (starting.current || missingRepository) return false;
    starting.current = true;
    try {
      await onStart({
        repo: repo?.full_name || "",
        branch: branch || "main",
        task: task.trim() || "Analyze the attached image(s).",
        mode,
        productMode,
        attachments,
      });
      setTask((current) => current === task ? "" : current);
      return true;
    } finally {
      starting.current = false;
    }
  };

  const projectScope = JSON.stringify([sessionId, repo?.full_name, branch]);
  const renderProjectTrigger: ComposerWorkspaceBarProps["renderProjectTrigger"] =
    onRepoClick || onProjectSelect || onNoProject
      ? (trigger) => (
          <ProjectChooser
            key={projectScope}
            currentProject={repo?.full_name}
            projects={projects}
            onSelect={(project) => onProjectSelect?.(project, currentDraft())}
            onNewProject={() => onRepoClick?.(currentDraft())}
            onNoProject={() => onNoProject?.(currentDraft())}
          >
            {trigger}
          </ProjectChooser>
        )
      : undefined;

  return (
    <GitReviewProvider
      key={`${sessionId}:${activeRunId}`}
      isReviewOpen={isGitReviewOpen}
      isReviewActive={
        isGitReviewOpen || activeTab === "review" || activeTab === "changes"
      }
      isReviewDataEnabled={isGitReviewOpen}
      onReviewOpenChange={setIsGitReviewOpen}
    >
      <motion.div
        className="flex-1 flex bg-black relative overflow-hidden"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.3 }}
      >
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
          <ConversationHero
            projectName={repo?.name}
            showProjectChip={false}
            renderProjectTrigger={renderProjectTrigger}
          >
            <WebChatInputBar
              layout="hero"
              requireProvider
              sessionId={sessionId}
              input={task}
              onChange={setTask}
              onSubmit={submit}
              submissionUnavailableReason={missingRepository ? "Connect a repository to start." : undefined}
              imageDraft={imageDraft}
              mode={mode}
              onModeChange={onModeChange ?? setSetupMode}
              permissionMode={productMode}
              onPermissionModeChange={onProductModeChange}
              repoTree={repoTree}
              isLoadingRepoTree={isLoadingTree}
              repoTreeError={repoTreeError}
              retryRepoTree={retryRepoTree}
              workspaceBar={
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <WebComposerWorkspaceBar
                    scopeKey={projectScope}
                    projectName={repo?.name}
                    renderProjectTrigger={renderProjectTrigger}
                  />
                  {hasRepositoryContext ? (
                    <ChatBranchSelector placement="below" onBranchSelect={onBranchSelect} />
                  ) : null}
                </div>
              }
            />
          </ConversationHero>
        </main>

        {isRightSidebarOpen ? (
          <SidebarHeader
            sidebarWidth={renderedSidebarWidth}
            isViewingContent={isViewingContent}
            contentTabs={contentTabs}
            activeContentTabId={activeContentTabId}
            onSelectReview={() => {
              setIsViewingContent(false);
              setActiveTab("review");
            }}
            onSelectContent={(id) => {
              selectContentTab(id);
              setActiveTab("review");
            }}
            onCloseReview={onCloseRightSidebar}
            onCloseContent={closeContentTab}
            onOpenFiles={() => {
              openFilesTab();
              setActiveTab("files");
            }}
            onOpenChanges={toggleChangesPanel}
            onExpand={() => setIsGitReviewOpen(true)}
            onCloseSidebar={onCloseRightSidebar}
          />
        ) : null}
        <motion.aside
          initial={false}
          animate={{
            width: isRightSidebarOpen ? renderedSidebarWidth : 0,
          }}
          transition={
            isResizing
              ? { duration: 0 }
              : { duration: 0.15, ease: [0.23, 1, 0.32, 1] }
          }
          className={`border-l border-zinc-800 bg-black flex flex-col overflow-hidden shrink-0 relative max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-50 ${
            !isRightSidebarOpen ? "border-transparent" : ""
          }`}
        >
          {isRightSidebarOpen && (
            <Resizer
              side="right"
              onResizeStart={() => setIsResizing(true)}
              onResizeEnd={() => setIsResizing(false)}
              onResize={(delta) =>
                setSidebarWidth((prev) =>
                  Math.max(320, Math.min(720, prev + delta)),
                )
              }
            />
          )}

          <div
            className="flex-1 flex flex-col min-w-0"
            style={{ width: renderedSidebarWidth }}
          >
            <SidebarContent
              isViewingContent={isViewingContent}
              activeTab={activeTab}
              isLoadingContent={isLoadingContent}
              contentError={contentError}
              selectedFile={selectedFile}
              selectedDiff={selectedDiff}
              repo={githubRepo}
              isGitHubLoaded={isGitHubLoaded}
              repoTree={repoTree}
              isLoadingTree={!!isLoadingTree}
              repoTreeError={repoTreeError}
              retryRepoTree={retryRepoTree}
              branch={githubBranch || "main"}
              handleGitHubFileSelect={handleGitHubFileSelect}
              handleFileClick={handleFileClick}
              onDiffSelected={handleSidebarDiffSelected}
              explorerRef={explorerRef}
              sandboxId={sessionId}
              runId={activeRunId}
              onOpenFiles={() => setActiveTab("files")}
              onCloseTree={() => setActiveTab("review")}
              onToggleChanges={toggleChangesPanel}
            />
          </div>
        </motion.aside>

        <GitReviewDialog
          key={`${activeRunId}:${isGitReviewOpen ? "open" : "closed"}:review`}
        />
      </motion.div>
    </GitReviewProvider>
  );
}
