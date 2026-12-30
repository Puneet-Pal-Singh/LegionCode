import { sandboxCapacityNotice } from "../../lib/provider-recovery";
import { WorkspaceSummaryLayout, type ArtifactOpenHandler } from "@legioncode/client-ui";
import {
  useRef,
  useEffect,
  useState,
  useMemo,
  useCallback,
} from "react";
import { type ProductMode, type RunMode } from "@repo/shared-types";
import { FileExplorerHandle } from "../FileExplorer";
import { ChatInterface } from "../chat/ChatInterface";
import { RunContextProvider } from "../../hooks/useRunContext";
import type { UseChatResult } from "../../hooks/useChat";
import { buildChatAppendMessage } from "../../hooks/useChatCore";
import { useGitStatus } from "../../hooks/useGitStatus";
import { useWorkspaceState } from "./workspace/useWorkspaceState";
import { useGitHubTree } from "./workspace/useGitHubTree";
import { useFileLoader } from "./workspace/useFileLoader";
import { useStatusSync } from "./workspace/useStatusSync";
import { SidebarContent, type WebPanelHost } from "./workspace/SidebarContent";
import type { SelectedFile } from "./workspace/useWorkspaceState";
import { GitReviewProvider } from "../git/GitReviewContext";
import { GitReviewDialog } from "../git/GitReviewDialog";
import { WorkspaceFilesTree } from "./workspace/WorkspaceFilesTree";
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
    status: InitialPromptSubmissionStatus | "stopped",
  ) => void;
  onInitialPromptRetry: (id: InitialPromptSubmissionId) => void;
  onInitialPromptHandled: (id: InitialPromptSubmissionId) => void;
  onHookSettingsContextChange?: (context: {
    workspaceId: string;
    audits: readonly HookSettingsAuditReadModel[];
  }) => void;
  panel: WebPanelHost;
  setIsRightSidebarOpen: (open: boolean) => void;
  isGitReviewOpen?: boolean;
  onGitReviewOpenChange?: (open: boolean) => void;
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
  panel,
  setIsRightSidebarOpen,
  isGitReviewOpen = false,
  onGitReviewOpenChange,
  summaryActionRequest,
  savedSources,
  onOpenRepositoryPicker,
}: WorkspaceProps) {
  const isSessionPersisted = isSessionPersistenceReady(
    sessionPersistenceStatus,
  );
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

  const sidebar = useWorkspaceState();
  const {
    openChanges, openFileTab, openSourcesTab, openContextTab, setIsLoadingContent, setContentError,
  } = sidebar;
  const reviewing = panel.visible && sidebar.activeId === "changes";

  useEffect(() => {
    if (!summaryActionRequest || summaryActionRequest.action === "commit") return;
    setIsRightSidebarOpen(true);
    if (summaryActionRequest.action === "sources") openSourcesTab();
    else openChanges();
  }, [summaryActionRequest, setIsRightSidebarOpen, openSourcesTab, openChanges]);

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
    }, undefined, initialPromptSubmission.expectedLead)
      .then((outcome) => {
        if (outcome.status === "cancelled" && outcome.admission === "not-dispatched") {
          onInitialPromptStatusChange(initialPromptSubmission.id, "stopped");
          return;
        }
        if (
          outcome.status === "accepted" ||
          (outcome.status === "cancelled" &&
            outcome.admission === "accepted")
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
        console.warn("[Workspace] Initial message was not confirmed:", message);
        onInitialPromptStatusChange(initialPromptSubmission.id, "failed");
        return;
      })
      .catch((error) => {
        console.error("[Workspace] Failed to submit initial message:", error);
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
  const explicitReviewOpen = isGitReviewOpen || reviewing;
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
      setIsRightSidebarOpen(true);
    },
    [openFileTab, setIsRightSidebarOpen],
  );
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
  // These handlers reach every memoized reply and workflow. Keep them stable
  // while the active reply streams, and rebind when the checkout changes.
  const openTranscriptArtifact = useCallback<ArtifactOpenHandler>((path, content, options) => {
    if (options?.refreshFromWorkspace) {
      void handleFileClick(path);
      return;
    }
    rememberSavedPreview();
    handleOpenFileTab({ path, content, startingLineNumber: options?.startingLineNumber });
  }, [handleFileClick, rememberSavedPreview, handleOpenFileTab]);
  const openTranscriptReview = useCallback(() => {
    openChanges();
    setIsRightSidebarOpen(true);
  }, [openChanges, setIsRightSidebarOpen]);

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
  useEffect(() => {
    explorerRef.current?.refresh();
  }, [activeRunId, canonicalRunStatus]);

  const initialTab = useRef(sidebar.activeId);
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || isHydrating || !panel.visible) return;
    restored.current = true;
    if (!summaryActionRequest && sidebar.activeId === initialTab.current &&
        localStorage.getItem("legioncode_is_viewing_content") === "true") {
      restoreLastViewedFile();
    }
  }, [isHydrating, panel.visible, restoreLastViewedFile, sidebar.activeId, summaryActionRequest]);

  return (
    <RunContextProvider runId={activeRunId} sessionId={sessionId}>
      <GitReviewProvider
        key={`${sessionId}:${activeRunId}`}
        isReviewOpen={isGitReviewOpen}
        isReviewActive={explicitReviewOpen}
        isReviewDataEnabled={liveGitReviewEnabled}
        onReviewOpenChange={onGitReviewOpenChange ?? (() => undefined)}
        isGitWorkspaceRecovering={false}
        artifactIdentity={conversationScope}
        hostedSavedReviewKey={hostedSavedReviewKey}
        isSavedReviewSidebarVisible={reviewing}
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
          <WorkspaceSummaryLayout allowInline={false}>
          <main className="ui-center-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
            {initialPromptSubmission?.status === "queued" && (
              <div role="status" className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-sm">
                Preparing your message…
                <button type="button" onClick={() => onInitialPromptStatusChange(initialPromptSubmission.id, "stopped")}>Stop</button>
              </div>
            )}
            {initialPromptSubmission?.status === "failed" ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-sm text-amber-100"
              >
                <span>
                  {initialPromptSubmission.stoppedBeforeSend
                    ? "Stopped before sending. Your message is saved in this tab."
                    : sandboxCapacityNotice(chatError)
                    ? "Your message is saved in this tab. Retry after the indicated wait."
                    : "Delivery is unconfirmed. Your message is saved in this tab."}
                </span>
                <button
                  type="button"
                  className="rounded-md border border-amber-200/30 px-3 py-1 font-medium hover:bg-amber-500/15"
                  onClick={() =>
                    onInitialPromptRetry(initialPromptSubmission.id)
                  }
                >
                  {initialPromptSubmission.stoppedBeforeSend ? "Send message" : "Retry message"}
                </button>
                {initialPromptSubmission.stoppedBeforeSend && (
                  <button type="button" onClick={() => onInitialPromptHandled(initialPromptSubmission.id)}>Discard</button>
                )}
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
              onArtifactOpen={openTranscriptArtifact}
              onReviewOpen={openTranscriptReview}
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
                setIsRightSidebarOpen(true);
              }}
            />
          </main>
          </WorkspaceSummaryLayout>

          <SidebarContent
            host={panel}
            state={sidebar}
            savedSources={savedSources}
            files={{
              repo, isGitHubLoaded, repoTree, isLoadingTree: Boolean(isLoadingTree), repoTreeError,
              retryRepoTree, branch, explorerRef, sandboxId, runId: activeRunId,
              checkoutTurn: conversationScope ?? undefined,
              onGitHubFileSelect: handleGitHubFileSelect, onLocalFileSelect: handleFileClick,
            }}
          />
          {isConversationSurfaceReady ? (
            <GitReviewDialog
              key={`${activeRunId}:${isGitReviewOpen ? "open" : "closed"}`}
              contentTabs={sidebar.contentTabs}
              isLoadingContent={sidebar.isLoadingContent}
              contentError={sidebar.contentError}
              onSelectContent={sidebar.selectTab}
              onCloseContent={sidebar.closeTab}
              onOpenFilesTab={sidebar.openFilesTab}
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
