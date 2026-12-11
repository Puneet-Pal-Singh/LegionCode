import { clampRightSidebarWidth, WorkspaceSummaryLayout } from "@legioncode/client-ui";
import {
  useRef,
  useEffect,
  useState,
  useMemo,
  useCallback,
  type Dispatch,
  type SetStateAction,
} from "react";
import { type ProductMode, type RunMode } from "@repo/shared-types";
import { motion } from "framer-motion";
import { FileExplorerHandle } from "../FileExplorer";
import { ChatInterface } from "../chat/ChatInterface";
import { RunContextProvider } from "../../hooks/useRunContext";
import type { UseChatResult } from "../../hooks/useChat";
import { buildChatAppendMessage } from "../../hooks/useChatCore";
import { cn } from "@legioncode/client-ui";
import { useGitStatus } from "../../hooks/useGitStatus";
import { Resizer } from "../ui/Resizer";
import { useWorkspaceState } from "./workspace/useWorkspaceState";
import { useGitHubTree } from "./workspace/useGitHubTree";
import { useFileLoader } from "./workspace/useFileLoader";
import { useStatusSync } from "./workspace/useStatusSync";
import { useSidebarOrchestration } from "./workspace/useSidebarOrchestration";
import { SidebarHeader } from "./workspace/SidebarHeader";
import { SidebarContent } from "./workspace/SidebarContent";
import { TabType, type SelectedFile } from "./workspace/useWorkspaceState";
import { GitReviewProvider } from "../git/GitReviewContext";
import { GitReviewDialog } from "../git/GitReviewDialog";
import { WorkspaceFilesTree } from "./workspace/SidebarTreeOverlay";
import { GitCommitDialog } from "../git/GitCommitDialog";
import type { SessionStatus } from "../../types/session";
import type { SessionPersistenceStatus } from "../../lib/session-persistence";
import { isSessionPersistenceReady } from "../../lib/session-persistence";
import {
  deriveCanonicalRunStatus,
  deriveWorkspaceRunUiState,
} from "./workspace/runUiState";
import { logClientEvent } from "../../lib/client-logger.js";
import type {
  InitialPromptSubmission,
  InitialPromptSubmissionId,
  InitialPromptSubmissionStatus,
} from "../../lib/initial-prompt-submission";
import { useCompletedTurnReview } from "@legioncode/client-ui";
import { buildHookSettingsAuditReadModel, type HookSettingsAuditReadModel } from "@legioncode/sdk";
import { useWorkspaceViewport } from "../../hooks/useWorkspaceViewport";
import type { SavedChatSourcesProjection } from "../../lib/saved-chat-sources";

interface WorkspaceProps {
  sessionId: string;
  chat: UseChatResult;
  savedReviewAccountId?: string | null;
  productMode: ProductMode;
  setProductMode: (mode: ProductMode) => void;
  registerFileCreatedRefresh: (callback: (() => void) | null) => void;
  sessionTitle?: string;
  sessionCreatedAt?: string;
  sessionUpdatedAt?: string;
  repository: string;
  mode?: RunMode;
  onModeChange?: (mode: RunMode) => void;
  isSessionRunning?: boolean;
  hasStartedSession?: boolean;
  isWorkspaceContextReady?: boolean;
  sessionPersistenceStatus?: SessionPersistenceStatus;
  onSessionStatusChange?: (runId: string, status: SessionStatus) => void;
  initialPromptSubmission?: InitialPromptSubmission | null;
  onInitialPromptClaim: (id: InitialPromptSubmissionId) => boolean;
  onInitialPromptStatusChange: (
    id: InitialPromptSubmissionId,
    status: InitialPromptSubmissionStatus,
  ) => void;
  onInitialPromptRetry: (id: InitialPromptSubmissionId) => void;
  onInitialPromptHandled: (id: InitialPromptSubmissionId) => void;
  onHookSettingsContextChange?: (context: {
    workspaceId: string;
    audits: readonly HookSettingsAuditReadModel[];
  }) => void;
  isRightSidebarOpen?: boolean;
  setIsRightSidebarOpen?: (open: boolean) => void;
  rightSidebarWidth?: number;
  setRightSidebarWidth?: Dispatch<SetStateAction<number>>;
  reviewSidebarFocusRequest?: number;
  isGitReviewOpen?: boolean;
  onGitReviewOpenChange?: (open: boolean) => void;
  onTabChange?: (tab: TabType) => void;
  summaryActionRequest?: { id: number; action: "changes" | "commit" | "sources" } | null;
  savedSources?: SavedChatSourcesProjection;
  onOpenRepositoryPicker?: () => void;
}

export function Workspace({
  sessionId,
  chat,
  savedReviewAccountId,
  productMode,
  setProductMode,
  registerFileCreatedRefresh,
  sessionTitle,
  sessionCreatedAt,
  sessionUpdatedAt,
  repository,
  mode = "build",
  onModeChange,
  isSessionRunning = false,
  hasStartedSession = false,
  isWorkspaceContextReady = true,
  sessionPersistenceStatus,
  onSessionStatusChange,
  initialPromptSubmission = null,
  onInitialPromptClaim,
  onInitialPromptStatusChange,
  onInitialPromptRetry,
  onInitialPromptHandled,
  onHookSettingsContextChange,
  isRightSidebarOpen = false,
  setIsRightSidebarOpen,
  rightSidebarWidth,
  setRightSidebarWidth,
  reviewSidebarFocusRequest = 0,
  isGitReviewOpen = false,
  onGitReviewOpenChange,
  onTabChange,
  summaryActionRequest,
  savedSources,
  onOpenRepositoryPicker,
}: WorkspaceProps) {
  const isSessionPersisted = isSessionPersistenceReady(
    sessionPersistenceStatus,
  );
  const { isCompact, isMobile } = useWorkspaceViewport();
  const explorerRef = useRef<FileExplorerHandle>(null);
  const sandboxId = sessionId;
  const [dismissedCommitRequestId, setDismissedCommitRequestId] = useState<
    number | null
  >(null);
  const isGitCommitOpen =
    summaryActionRequest?.action === "commit" &&
    summaryActionRequest.id !== dismissedCommitRequestId;
  const [isConversationSurfaceReady, setIsConversationSurfaceReady] =
    useState(false);

  // Custom Hooks
  const {
    activeTab,
    setActiveTab,
    sidebarWidth: internalSidebarWidth,
    setSidebarWidth: setInternalSidebarWidth,
    isResizing,
    setIsResizing,
    contentTabs,
    activeContentTabId,
    selectedFile,
    selectedDiff,
    selectedContext,
    selectedSources,
    openFileTab,
    openFilesTab,
    openSourcesTab,
    openContextTab,
    selectContentTab,
    closeContentTab,
    isViewingContent,
    setIsViewingContent,
    isLoadingContent,
    setIsLoadingContent,
    contentError,
    setContentError,
  } = useWorkspaceState();
  const sidebarWidth = rightSidebarWidth ?? internalSidebarWidth;
  const renderedSidebarWidth = isMobile
    ? "100vw"
    : isCompact
      ? "min(560px, 86vw)"
      : sidebarWidth;
  const setSidebarWidth = setRightSidebarWidth ?? setInternalSidebarWidth;

  useEffect(() => {
    if (!summaryActionRequest) return;
    if (summaryActionRequest.action === "commit") {
      return;
    }
    setIsRightSidebarOpen?.(true);
    if (summaryActionRequest.action === "sources") {
      setIsViewingContent(true);
      setActiveTab("review");
      openSourcesTab();
      return;
    }
    setIsViewingContent(false);
    setActiveTab("changes");
  }, [
    summaryActionRequest,
    setActiveTab,
    setIsRightSidebarOpen,
    setIsViewingContent,
    openSourcesTab,
  ]);

  useEffect(() => {
    onTabChange?.(activeTab);
  }, [activeTab, onTabChange]);

  const {
    repoTree,
    isLoadingTree,
    repoTreeError,
    retryRepoTree,
    repo,
    branch,
    isGitHubLoaded,
  } = useGitHubTree(repository);

  const {
    messages,
    restoredUserMessageIds,
    optimisticUserMessageId,
    input,
    handleInputChange,
    handleSubmit,
    append,
    reviseTurn,
    stop,
    isLoading,
    isHydrating,
    hasHydrated,
    hydrationStatus,
    hydrationError,
    retryHydration,
    runId: activeRunId,
    error: chatError,
    scopeRecoveryError,
    retryScopeRead,
    clearNonCanonicalError,
    debugEvents,
    isModelConfigReady,
    scope: conversationScope,
    serverTurnId,
    activeTurnProjection: activeTurn,
  } = chat;
  const ownedSavedReview = savedReviewAccountId && isWorkspaceContextReady &&
    conversationScope?.sessionId === sessionId && conversationScope.runId === activeRunId;
  const hostedSavedReviewKey = savedReviewAccountId === undefined ? undefined
    : ownedSavedReview && conversationScope
      ? JSON.stringify([savedReviewAccountId, sessionId, conversationScope.workspaceId,
          conversationScope.threadId, conversationScope.turnId, conversationScope.runAttemptId])
      : null;
  useEffect(() => {
    if (
      !initialPromptSubmission ||
      initialPromptSubmission.status === "queued" ||
      !hasHydrated ||
      !conversationScope ||
      conversationScope.sessionId !== sessionId ||
      conversationScope.runId !== activeRunId ||
      !restoredUserMessageIds.has(`client_msg_${initialPromptSubmission.id}`)
    ) {
      return;
    }
    // The exact queued client ID is in the durable transcript under the
    // server-owned turn scope, so the prompt was admitted even if its response
    // was lost. Retire the queue entry without submitting it again.
    onInitialPromptHandled(initialPromptSubmission.id);
  }, [
    activeRunId,
    conversationScope,
    hasHydrated,
    initialPromptSubmission,
    onInitialPromptHandled,
    restoredUserMessageIds,
    sessionId,
  ]);

  useEffect(() => {
    registerFileCreatedRefresh(() => explorerRef.current?.refresh());
    return () => registerFileCreatedRefresh(null);
  }, [registerFileCreatedRefresh]);
  const appendWhenPersisted = useCallback<typeof append>(
    async (...args) => {
      if (!isSessionPersisted) {
        throw new Error(
          "This conversation is still being saved. Retry after it is saved.",
        );
      }
      return append(...args);
    },
    [append, isSessionPersisted],
  );
  const reviseTurnWhenPersisted = useCallback<typeof reviseTurn>(
    async (...args) => {
      if (!isSessionPersisted) return false;
      return reviseTurn(...args);
    },
    [isSessionPersisted, reviseTurn],
  );
  const handleSubmitWhenPersisted = useCallback<typeof handleSubmit>(
    async (...args) => {
      if (!isSessionPersisted) return false;
      return handleSubmit(...args);
    },
    [handleSubmit, isSessionPersisted],
  );
  const { submitFollowUp, resumeInterruptedTurn } = chat;
  const submitFollowUpWhenPersisted = useCallback(
    async (
      text: string,
      attachments: Parameters<typeof submitFollowUp>[1],
      delivery: Parameters<typeof submitFollowUp>[2],
    ) => {
      if (!isSessionPersisted) return false;
      return submitFollowUp(text, attachments, delivery);
    },
    [submitFollowUp, isSessionPersisted],
  );
  const resumeInterruptedTurnWhenPersisted = useCallback(
    async (expectedTerminalSequence: number) => {
      if (!isSessionPersisted) return false;
      return resumeInterruptedTurn(expectedTerminalSequence);
    },
    [resumeInterruptedTurn, isSessionPersisted],
  );
  useEffect(() => {
    if (activeTurn.hasReplay && chatError) {
      clearNonCanonicalError();
    }
  }, [activeTurn.hasReplay, chatError, clearNonCanonicalError]);
  const hookSettingsAudits = useMemo(
    () =>
      activeTurn.projection
        ? buildHookSettingsAuditReadModel({
            events: activeTurn.projection.hookAudits,
          })
        : [],
    [activeTurn.projection],
  );
  useEffect(() => {
    const workspaceId = conversationScope?.workspaceId;
    if (!workspaceId) return;
    onHookSettingsContextChange?.({
      workspaceId,
      audits: hookSettingsAudits,
    });
  }, [
    conversationScope?.workspaceId,
    hookSettingsAudits,
    onHookSettingsContextChange,
  ]);
  const latestAssistantMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "assistant") {
        return messages[index]?.id ?? null;
      }
    }
    return null;
  }, [messages]);
  const completedTurnReview = useCompletedTurnReview(
    activeTurn.projection,
    latestAssistantMessageId,
  );
  const canonicalRunStatus = deriveCanonicalRunStatus({
    hasCanonicalTurn: activeTurn.hasCanonicalTurn,
    hasReplay: activeTurn.isReplayReady,
    terminalState: activeTurn.projection?.terminal?.state ?? null,
  });
  const hasPendingApproval = Boolean(activeTurn.projection?.pendingApproval);
  const pendingApprovalRequestId =
    activeTurn.projection?.pendingApproval?.approvalId ?? null;
  const runUiState = useMemo(
    () =>
      deriveWorkspaceRunUiState({
        canonicalRunStatus,
        hasPendingApproval,
        isChatLoading: activeTurn.isTransportPending,
        isSessionRunning: activeTurn.isActive,
        lastMessage: undefined,
      }),
    [
      activeTurn.isTransportPending,
      canonicalRunStatus,
      hasPendingApproval,
      activeTurn.isActive,
    ],
  );
  useEffect(() => {
    if (!initialPromptSubmission) {
      return;
    }
    if (initialPromptSubmission.status !== "queued") return;
    if (!hasHydrated) return;
    const exactPromptWasRestored = restoredUserMessageIds.has(
      `client_msg_${initialPromptSubmission.id}`,
    );
    if (
      exactPromptWasRestored &&
      conversationScope?.sessionId === sessionId &&
      conversationScope.runId === activeRunId
    ) {
      // A prior attempt already persisted this exact prompt under the
      // server-owned turn identity. Retire the queued retry without dispatch.
      onInitialPromptHandled(initialPromptSubmission.id);
      return;
    }
    if (exactPromptWasRestored) {
      // Wait for the server-owned scope read before deciding whether to retry.
      void retryScopeRead();
      return;
    }
    if (!isSessionPersisted) {
      return;
    }
    if (!isModelConfigReady) {
      return;
    }
    if (!isWorkspaceContextReady) return;
    if (!onInitialPromptClaim(initialPromptSubmission.id)) {
      return;
    }

    const prompt = initialPromptSubmission.prompt.trim();
    if (!prompt) {
      onInitialPromptHandled(initialPromptSubmission.id);
      return;
    }

    void appendWhenPersisted({
      ...buildChatAppendMessage(
        prompt,
        initialPromptSubmission.attachments?.imageAttachments ?? [],
      ),
      // Keep the admission key stable if the server accepted the request but
      // its response was lost and the queued prompt is retried.
      id: `client_msg_${initialPromptSubmission.id}`,
    })
      .then((outcome) => {
        if (
          outcome.status === "accepted" ||
          (outcome.status === "cancelled" &&
            outcome.admission !== "unconfirmed")
        ) {
          onInitialPromptHandled(initialPromptSubmission.id);
          return;
        }
        const message =
          outcome.status === "unconfirmed"
            ? outcome.message
            : outcome.status === "cancelled"
              ? "The stopped request may have been admitted. Check the saved conversation before retrying."
              : "The queued prompt belongs to a conversation that is no longer active.";
        const admissionIsUnconfirmed =
          outcome.status === "unconfirmed" ||
          (outcome.status === "cancelled" &&
            outcome.admission === "unconfirmed");
        if (admissionIsUnconfirmed && outcome.scope) {
          // Resolve an ambiguous response with safe reads. A retry keeps the
          // same client message ID and remains an explicit user action.
          retryHydration();
          void retryScopeRead();
        }
        console.warn("[Workspace] Setup prompt was not confirmed:", message);
        onInitialPromptStatusChange(initialPromptSubmission.id, "failed");
        return;
      })
      .catch((error) => {
        console.error("[Workspace] Failed to submit setup prompt:", error);
        onInitialPromptStatusChange(initialPromptSubmission.id, "failed");
      });
  }, [
    appendWhenPersisted,
    initialPromptSubmission,
    hasHydrated,
    conversationScope,
    sessionId,
    activeRunId,
    restoredUserMessageIds,
    isModelConfigReady,
    isWorkspaceContextReady,
    isSessionPersisted,
    onInitialPromptClaim,
    onInitialPromptStatusChange,
    onInitialPromptHandled,
    retryHydration,
    retryScopeRead,
  ]);
  const {
    isApprovalWaitingRun,
    isEffectiveCanonicalRunActive,
    isRunLoading,
    canStopRun,
  } = runUiState;
  const explicitReviewOpen =
    isGitReviewOpen ||
    (isRightSidebarOpen && (activeTab === "review" || activeTab === "changes"));
  const liveGitReviewEnabled =
    explicitReviewOpen &&
    isEffectiveCanonicalRunActive &&
    !completedTurnReview.turnId;
  useEffect(() => {
    logClientEvent("run/ui-state", "derived", {
      runId: activeRunId,
      kind: runUiState.kind,
      canonicalStatus: canonicalRunStatus,
      canonicalTurn: activeTurn.hasCanonicalTurn,
      pendingApproval: hasPendingApproval,
      pendingApprovalRequestId,
      chatLoading: activeTurn.isTransportPending,
      sessionRunning: isSessionRunning,
      runLoading: isRunLoading,
      approvalWaiting: isApprovalWaitingRun,
      canStop: canStopRun,
      liveGitReviewEnabled,
    });
  }, [
    activeRunId,
    canStopRun,
    canonicalRunStatus,
    hasPendingApproval,
    isApprovalWaitingRun,
    activeTurn.isTransportPending,
    isRunLoading,
    activeTurn.hasCanonicalTurn,
    isSessionRunning,
    liveGitReviewEnabled,
    pendingApprovalRequestId,
    explicitReviewOpen,
    runUiState.kind,
  ]);
  const { refetch: refetchGitStatus } = useGitStatus(
    activeRunId,
    sessionId,
    liveGitReviewEnabled,
  );

  const handleOpenFileTab = useCallback(
    (file: SelectedFile) => {
      openFileTab(file);
      setActiveTab("review");
      setIsRightSidebarOpen?.(true);
    },
    [openFileTab, setActiveTab, setIsRightSidebarOpen],
  );
  const toggleChangesPanel = useCallback(() => {
    setIsViewingContent(false);
    setActiveTab((current) => (current === "changes" ? "review" : "changes"));
  }, [setActiveTab, setIsViewingContent]);
  const toggleFilesPanel = useCallback(() => {
    if (activeTab === "files") {
      setActiveTab("review");
      return;
    }
    if (!isViewingContent) {
      openFilesTab();
    }
    setActiveTab("files");
  }, [activeTab, isViewingContent, openFilesTab, setActiveTab]);

  const { handleFileClick, handleGitHubFileSelect, restoreLastViewedFile, rememberSavedPreview } = useFileLoader({
    sessionId,
    runId: activeRunId,
    checkoutTurn: conversationScope ?? undefined,
    setIsLoadingContent,
    setContentError,
    openFileTab: handleOpenFileTab,
  });
  const handleFullscreenFileClick = (path: string) => handleFileClick(path, openFileTab);
  const handleFullscreenGitHubFileSelect = (path: string) => handleGitHubFileSelect(path, openFileTab);

  // Composed orchestration hooks
  const { handleStopRun } = useStatusSync({
    activeRunId,
    canonicalRunStatus,
    isApprovalWaitingRun,
    pendingApprovalRequestId,
    stop,
    refetchGitStatus,
    onSessionStatusChange,
  });
  const { handleSidebarDiffSelected } = useSidebarOrchestration({
    activeRunId,
    canonicalRunStatus,
    isHydrating,
    isViewingContent,
    activeContentTabId,
    selectedFile,
    selectedDiff,
    restoreLastViewedFile,
    explorerRef,
    setIsViewingContent,
    setActiveTab,
    setIsRightSidebarOpen,
    reviewSidebarFocusRequest,
  });

  return (
    <RunContextProvider runId={activeRunId} sessionId={sessionId}>
      <GitReviewProvider
        key={`${sessionId}:${activeRunId}`}
        isReviewOpen={isGitReviewOpen}
        isReviewActive={
          isGitReviewOpen || activeTab === "review" || activeTab === "changes"
        }
        isReviewDataEnabled={liveGitReviewEnabled}
        onReviewOpenChange={onGitReviewOpenChange ?? (() => undefined)}
        isGitWorkspaceRecovering={false}
        artifactIdentity={conversationScope}
        hostedSavedReviewKey={hostedSavedReviewKey}
        isSavedReviewSidebarVisible={isRightSidebarOpen && (activeTab === "review" || activeTab === "changes")}
        canonicalTurnReview={
          completedTurnReview.turnId
            ? {
                turnId: completedTurnReview.turnId,
                files: completedTurnReview.files,
                loadFileDiff: completedTurnReview.loadFileDiff,
                error: completedTurnReview.error,
              }
            : null
        }
      >
        <div className="ui-center-surface flex min-h-0 flex-1 overflow-hidden relative">
          {/* Measure only the chat area after the real review pane takes its space. */}
          <WorkspaceSummaryLayout allowInline={!isCompact || !isRightSidebarOpen}>
          <main className="ui-center-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
            {initialPromptSubmission &&
            initialPromptSubmission.status === "failed" ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-sm text-amber-100"
              >
                <span>
                  The setup prompt could not be confirmed. It remains queued.
                </span>
                <button
                  type="button"
                  className="rounded-md border border-amber-200/30 px-3 py-1 font-medium hover:bg-amber-500/15"
                  onClick={() =>
                    onInitialPromptRetry(initialPromptSubmission.id)
                  }
                >
                  Retry setup prompt
                </button>
              </div>
            ) : null}
            <ChatInterface
              chatProps={{
                prepareHostedMutation: chat.prepareHostedMutation,
                messages,
                optimisticUserMessageId,
                runId: activeRunId,
                input,
                handleInputChange,
                handleSubmit: handleSubmitWhenPersisted,
                submitFollowUp: submitFollowUpWhenPersisted,
                resumeInterruptedTurn: resumeInterruptedTurnWhenPersisted,
                applyStartedQueueReceipt: chat.applyStartedQueueReceipt,
                append: appendWhenPersisted,
                reviseTurn: reviseTurnWhenPersisted,
                stop: handleStopRun,
                isLoading,
                hasHydrated,
                hydrationStatus,
                hydrationError,
                retryHydration,
                error: chatError,
                scopeRecoveryError,
                retryScopeRead,
                debugEvents,
                serverTurnId,
                conversationScope,
                activeTurnProjection: activeTurn,
              }}
              sessionId={sessionId}
              initialPromptSubmission={initialPromptSubmission}
              hasStartedSession={hasStartedSession}
              mode={mode}
              onModeChange={onModeChange}
              permissionMode={productMode}
              onPermissionModeChange={setProductMode}
              repoTree={repoTree}
              isLoadingRepoTree={isLoadingTree || isHydrating}
              repoTreeError={repoTreeError}
              retryRepoTree={retryRepoTree}
              projectName={repository.split("/").filter(Boolean).at(-1)}
              onProjectClick={onOpenRepositoryPicker}
              onPresentationReadyChange={setIsConversationSurfaceReady}
              onArtifactOpen={(path, content, options) => {
                if (options?.refreshFromWorkspace) {
                  void handleFileClick(path);
                  return;
                }
                rememberSavedPreview();
                handleOpenFileTab({
                  path,
                  content,
                  startingLineNumber: options?.startingLineNumber,
                });
              }}
              onReviewOpen={() => {
                setIsViewingContent(false);
                setActiveTab("review");
                setIsRightSidebarOpen?.(true);
              }}
              onContextOpen={(budget, usage) => {
                openContextTab(budget, usage, {
                  title: sessionTitle ?? sessionId,
                  messageCount: messages.length,
                  userMessageCount: messages.filter(
                    (message) => message.role === "user",
                  ).length,
                  assistantMessageCount: messages.filter(
                    (message) => message.role === "assistant",
                  ).length,
                  createdAt: sessionCreatedAt ?? "",
                  updatedAt: sessionUpdatedAt ?? "",
                });
                setIsRightSidebarOpen?.(true);
                setActiveTab("review");
              }}
            />
          </main>
          </WorkspaceSummaryLayout>

          {isConversationSurfaceReady && isRightSidebarOpen ? (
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
              onCloseReview={() => setIsRightSidebarOpen?.(false)}
              onCloseContent={closeContentTab}
              onOpenFiles={toggleFilesPanel}
              onOpenChanges={toggleChangesPanel}
              onExpand={() => {
                setIsRightSidebarOpen?.(true);
                onGitReviewOpenChange?.(true);
              }}
              onCloseSidebar={() => setIsRightSidebarOpen?.(false)}
              position={isMobile ? "inline" : "fixed"}
            />
          ) : null}

          {/* Combined Sidebar */}
          <motion.aside
            initial={false}
            animate={{ width: isRightSidebarOpen ? renderedSidebarWidth : 0 }}
            transition={
              isResizing
                ? { duration: 0 }
                : { duration: 0.15, ease: [0.23, 1, 0.32, 1] }
            }
            className={cn(
              "relative flex shrink-0 flex-col overflow-hidden border-l border-zinc-800 bg-black",
              "max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-50 max-[1100px]:shadow-[-24px_0_60px_rgba(0,0,0,0.55)]",
              isMobile && "border-l-0",
              !isRightSidebarOpen && "border-transparent",
            )}
          >
            {isConversationSurfaceReady && isRightSidebarOpen && (
              <Resizer
                side="right"
                onResizeStart={() => setIsResizing(true)}
                onResizeEnd={() => setIsResizing(false)}
                onResize={(delta) =>
                  setSidebarWidth((prev) =>
                    clampRightSidebarWidth(prev + delta),
                  )
                }
              />
            )}

            <div
              className="flex flex-1 flex-col min-w-0"
              style={{ width: renderedSidebarWidth }}
            >
              <SidebarContent
                isViewingContent={isViewingContent}
                activeTab={activeTab}
                isLoadingContent={isLoadingContent}
                contentError={contentError}
                selectedFile={selectedFile}
                selectedDiff={selectedDiff}
                selectedContext={selectedContext}
                selectedSources={selectedSources !== null}
                savedSources={savedSources ?? { images: [], status: "ready", error: null }}
                repo={repo}
                isGitHubLoaded={isGitHubLoaded}
                repoTree={repoTree}
                isLoadingTree={!!isLoadingTree}
                repoTreeError={repoTreeError}
                retryRepoTree={retryRepoTree}
                branch={branch}
                handleGitHubFileSelect={handleGitHubFileSelect}
                handleFileClick={handleFileClick}
                onDiffSelected={handleSidebarDiffSelected}
                explorerRef={explorerRef}
                sandboxId={sandboxId}
                runId={activeRunId}
                checkoutTurn={conversationScope ?? undefined}
                onOpenFiles={toggleFilesPanel}
                onCloseTree={() => setActiveTab("review")}
                onToggleChanges={toggleChangesPanel}
              />
            </div>
          </motion.aside>
          {isConversationSurfaceReady ? (
            <GitReviewDialog
              key={`${activeRunId}:${isGitReviewOpen ? "open" : "closed"}`}
              contentTabs={contentTabs}
              isLoadingContent={isLoadingContent}
              contentError={contentError}
              onSelectContent={selectContentTab}
              onCloseContent={closeContentTab}
              onOpenFilesTab={openFilesTab}
              renderFilesRail={(onFileOpened) => (
                <WorkspaceFilesTree
                  repo={repo}
                  isGitHubLoaded={isGitHubLoaded}
                  branch={branch}
                  repoTree={repoTree}
                  isLoadingTree={Boolean(isLoadingTree)}
                  repoTreeError={repoTreeError}
                  retryRepoTree={retryRepoTree}
                  onGitHubFileSelect={(path) => {
                    onFileOpened(path);
                    void handleFullscreenGitHubFileSelect(path);
                  }}
                  explorerRef={explorerRef}
                  sandboxId={sandboxId}
                  runId={activeRunId}
                  checkoutTurn={conversationScope ?? undefined}
                  onLocalFileSelect={(path) => {
                    onFileOpened(path);
                    void handleFullscreenFileClick(path);
                  }}
                />
              )}
            />
          ) : null}
          {!isConversationSurfaceReady ? (
            <div className="absolute inset-0 z-[110] flex items-center justify-center bg-black">
              <div
                aria-hidden="true"
                className="h-5 w-5 animate-spin rounded-full border-2 border-zinc-800 border-t-zinc-300"
              />
            </div>
          ) : null}
          <GitCommitDialog
            isOpen={isGitCommitOpen}
            onClose={() => {
              if (summaryActionRequest?.action === "commit") {
                setDismissedCommitRequestId(summaryActionRequest.id);
              }
            }}
          />
        </div>
      </GitReviewProvider>
    </RunContextProvider>
  );
}
