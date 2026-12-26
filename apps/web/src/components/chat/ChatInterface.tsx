import { TurnControls } from "@legioncode/client-ui";
import { resolveHydratedChatImageSource } from "./chatMessageImagePresentation";
import { loadCodeArtifactContent } from "../../services/api/codeArtifactReads";
import { ChatDebugPanel } from "./chat-interface/ChatDebugPanel";
import { WebComposerWorkspaceBar } from "./WebComposerWorkspaceBar";
import { buildConversationTurns } from "@legioncode/sdk";
import { SetupLauncher } from "../agent/setupDraft";
import { useContext, useRef, useEffect, useMemo, useCallback } from "react";
import {
  RunIdSchema,
  RunAttemptIdSchema,
  ThreadIdSchema,
  TurnIdSchema,
  WorkspaceIdSchema,
  type ContextBudgetSnapshot,
  type UsageCostSnapshot,
} from "@legioncode/sdk";
import type { ChatSubmitAttachments } from "@legioncode/client-ui";
import type { Message } from "@ai-sdk/react";
import { type ProductMode, type RunMode } from "@repo/shared-types";
import type { ProviderId } from "../../types/provider";
import type { ChatDebugEvent } from "../../types/chat-debug.js";
import type { ConversationScope } from "@legioncode/sdk";
import type { ConversationScopeHttpError } from "@legioncode/sdk";
import type { SubmissionOutcome } from "@legioncode/sdk";
import type { PlatformHttpTransportOptions } from "@legioncode/sdk";
import type { HydrationStatus } from "../../services/ChatHydrationService";
import { getProviderRecoveryAdvice } from "../../lib/provider-recovery";
import { useAuth } from "../../contexts/AuthContext";
import { useProviderStore } from "../../hooks/useProviderStore.js";
import { dispatchOpenSettingsDialog } from "../../lib/settings-dialog-events.js";
import { buildTurnMessageMetadata } from "@legioncode/client-ui";
import { useGitReview } from "../git/useGitReview";
import { resolveModelLabel } from "./chat-interface/modelLabels";
import { useChangedFilesController } from "./chat-interface/useChangedFilesController";
import { useApprovalController } from "./chat-interface/useApprovalController";
import {
  useActiveTurnProjection,
  type ActiveTurnProjection,
} from "../../hooks/useActiveTurnProjection.js";
import { useCompletedTurnReview } from "@legioncode/client-ui";
import { useReviewCommentSubmission } from "./chat-interface/useReviewCommentSubmission";
import {
  ChatComposerControls,
  type ComposerLayout,
} from "./chat-interface/ChatComposerControls";
import { createHostedAppServerClient } from "../../services/api/appServerClient";
import { CloudEnvironments, ChatInterfaceView, QuestionDock, hasPendingQuestion } from "@legioncode/client-ui";
import { createWebPlatformClient } from "../../services/api/platformClient";
import { useChatPresentation } from "@legioncode/client-ui";
import type { InitialPromptSubmission } from "../../lib/initial-prompt-submission";
import { useConversationLifecycleProjections, useSettledTurnPreview } from "../../hooks/useConversationLifecycleProjections";
import { mergeLifecycleProjections } from "@legioncode/sdk";
import {
  updateComposerPreferences,
  useComposerPreferences,
} from "../../lib/composer-preferences";
import {
  type ChatErrorNoticeProps,
  ThreadInputQueuePanel,
  type ComposerDelivery,
  resumeUnavailableMessage,
} from "@legioncode/client-ui";
import { useThreadInputQueue } from "../../hooks/chat/useThreadInputQueue";
import { useConversationMutationAvailability } from "../../hooks/chat/useConversationMutationAvailability";
import type { ArtifactOpenHandler } from "@legioncode/client-ui";
import { useStableChatLoadingIndicator } from "@legioncode/client-ui";
import { useChatAutoScroll } from "@legioncode/client-ui";

interface ChatInterfaceProps {
  chatProps: {
    prepareHostedMutation: NonNullable<PlatformHttpTransportOptions["prepareRequest"]>;
    messages: Message[];
    optimisticUserMessageId?: string | null;
    runId: string;
    input: string;
    handleInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
    handleSubmit: (
      event?: React.FormEvent,
      attachments?: ChatSubmitAttachments,
      delivery?: ComposerDelivery,
    ) => Promise<boolean>;
    submitFollowUp: (
      text: string,
      attachments: ChatSubmitAttachments | undefined,
      delivery: ComposerDelivery,
    ) => Promise<boolean>;
    resumeInterruptedTurn: (
      expectedTerminalSequence: number,
    ) => Promise<boolean>;
    applyStartedQueueReceipt: (
      receipt: Extract<
        import("@legioncode/sdk").ThreadInputReceipt,
        { status: "started" }
      >,
      expectedScope: ConversationScope,
    ) => boolean;
    append: (
      message: { role: "user"; content: string },
      delivery?: ComposerDelivery,
    ) => Promise<SubmissionOutcome>;
    reviseTurn?: (turnId: string, content: string) => Promise<boolean>;
    stop: () => void;
    isLoading: boolean;
    hasHydrated?: boolean;
    hydrationStatus?: HydrationStatus | "loading" | "idle";
    hydrationError?: string | null;
    retryHydration?: () => void;
    error?: string | null;
    scopeRecoveryError: ConversationScopeHttpError | null;
    retryScopeRead: () => Promise<void>;
    debugEvents?: ChatDebugEvent[];
    conversationScope?: ConversationScope | null;
    serverTurnId?: string | null;
    activeTurnProjection?: ActiveTurnProjection;
  };
  sessionId: string;
  initialPromptSubmission?: InitialPromptSubmission | null;
  hasStartedSession?: boolean;
  mode?: RunMode;
  onModeChange?: (mode: RunMode) => void;
  permissionMode?: ProductMode;
  onPermissionModeChange?: (mode: ProductMode) => void;
  onArtifactOpen?: ArtifactOpenHandler;
  onReviewOpen?: () => void;
  onContextOpen?: (
    budget: ContextBudgetSnapshot,
    usage: UsageCostSnapshot | null,
  ) => void;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
  repoTree?: Array<{ path: string; type: string; sha: string }>;
  isLoadingRepoTree?: boolean;
  repoTreeError?: string | null;
  retryRepoTree?: () => void;
  projectName?: string;
  onProjectClick?: () => void;
  onPresentationReadyChange?: (ready: boolean) => void;
}

const EMPTY_REPO_TREE: NonNullable<ChatInterfaceProps["repoTree"]> = [];
const EMPTY_DEBUG_EVENTS: ChatDebugEvent[] = [];

export function ChatInterface({
  chatProps,
  sessionId,
  initialPromptSubmission = null,
  hasStartedSession = false,
  mode = "build",
  onModeChange,
  permissionMode,
  onPermissionModeChange,
  onArtifactOpen,
  onReviewOpen,
  onContextOpen,
  onModelSelect,
  repoTree = EMPTY_REPO_TREE,
  isLoadingRepoTree = false,
  repoTreeError,
  retryRepoTree,
  projectName,
  onProjectClick,
  onPresentationReadyChange,
}: ChatInterfaceProps) {
  const composerPreferences = useComposerPreferences();
  const loadArtifactContent = useCallback(
    (key: string, signal?: AbortSignal) =>
      loadCodeArtifactContent(sessionId, key, signal),
    [sessionId],
  );
  const {
    messages,
    optimisticUserMessageId = null,
    runId,
    input,
    handleInputChange,
    handleSubmit,
    append,
    stop,
    isLoading,
    hasHydrated = true,
    hydrationStatus = "idle",
    hydrationError,
    retryHydration,
    error,
    scopeRecoveryError,
    retryScopeRead,
    debugEvents = EMPTY_DEBUG_EVENTS,
    conversationScope,
    serverTurnId,
  } = chatProps;
  const scrollRef = useRef<HTMLDivElement>(null);

  const localActiveTurn = useActiveTurnProjection({
    turnId: serverTurnId,
    transportLoading: isLoading,
    enabled: !chatProps.activeTurnProjection,
  });
  const activeTurn = chatProps.activeTurnProjection ?? localActiveTurn;
  const lifecycleProjection = activeTurn.projection;
  const { isMutationAllowed, interruptAvailable, unavailableReason: mutationUnavailableReason } =
    useConversationMutationAvailability(sessionId, runId, conversationScope ?? null, activeTurn);
  const questionClient = useMemo(() => createHostedAppServerClient({
    prepareRequest: chatProps.prepareHostedMutation,
    timeoutMs: null,
  }), [chatProps.prepareHostedMutation]);
  const mutationClient = useMemo(() => createWebPlatformClient({ prepareRequest: chatProps.prepareHostedMutation }), [chatProps.prepareHostedMutation]);
  const compactActiveTurn = useCallback(async () => {
    const scope = conversationScope;
    if (!scope || !isMutationAllowed(scope)) return;
    await mutationClient.compactTurn({
      runId: RunIdSchema.parse(runId),
      sessionId: scope.sessionId,
      workspaceId: WorkspaceIdSchema.parse(scope.workspaceId),
      threadId: ThreadIdSchema.parse(scope.threadId),
      turnId: TurnIdSchema.parse(scope.turnId),
      runAttemptId: RunAttemptIdSchema.parse(scope.runAttemptId),
    });
  }, [conversationScope, isMutationAllowed, mutationClient, runId]);
  // The canonical lifecycle projection is the only workflow/activity source.
  // RunEvent and persisted activity backfills are deliberately not rendered.
  // Hydration still gates Send below. Only a live projection or a submission
  // from this view can render a pending workflow or offer Stop.
  const activeRunLoading = activeTurn.isActive || activeTurn.isTransportPending;
  const awaitingCanonicalLifecycle = activeRunLoading && !activeTurn.hasReplay;
  // A reservation can be stopped before it has a runtime to accept follow-ups.
  const acceptingFollowUps = activeRunLoading && activeTurn.hasReplay && !activeTurn.isTerminal &&
    lifecycleProjection?.turnId === conversationScope?.turnId;
  const activeQueueTarget = useMemo(
    () =>
      acceptingFollowUps && conversationScope
        ? {
            turnId: conversationScope.turnId,
            runAttemptId: conversationScope.runAttemptId,
          }
        : null,
    [acceptingFollowUps, conversationScope],
  );
  const queue = useThreadInputQueue(
    conversationScope ?? null,
    activeQueueTarget,
    JSON.stringify([lifecycleProjection?.turnId, lifecycleProjection?.runtimeAttempt?.runAttemptId,
      activeTurn.hasReplay, lifecycleProjection?.inputSequence, lifecycleProjection?.terminal?.state,
      lifecycleProjection?.recovery?.state, activeTurn.continuationStatus]),
    isMutationAllowed,
    mutationClient,
  );
  const { applyStartedQueueReceipt } = chatProps;
  const refreshQueue = queue.refresh;
  const lastQueue = useRef<typeof queue.snapshot>(null);
  useEffect(() => {
    const snapshot = queue.snapshot;
    const previous = lastQueue.current;
    lastQueue.current = snapshot;
    const started = snapshot?.latestStarted?.receipt;
    // A short queued run can finish between two reads. Only follow a terminal
    // receipt when this view actually saw that message waiting in its queue.
    const justStarted = snapshot && started && previous &&
      previous.workspaceId === snapshot.workspaceId && previous.threadId === snapshot.threadId &&
      previous.items.some((item) => item.itemId === started.itemId && item.delivery === "queue");
    if (
      !snapshot ||
      !started ||
      !conversationScope ||
      (snapshot.activeRunId !== started.runId && !(snapshot.activeRunId === null && justStarted)) ||
      conversationScope.runId === started.runId
    ) {
      return;
    }
    applyStartedQueueReceipt(started, conversationScope);
  }, [applyStartedQueueReceipt, conversationScope, queue.snapshot]);
  const submitFollowUp = useCallback(
    async (
      attachments: ChatSubmitAttachments | undefined,
      delivery: ComposerDelivery,
    ) => {
      if (!isMutationAllowed()) return false;
      const accepted = await chatProps.submitFollowUp(
        input,
        attachments,
        delivery,
      );
      if (accepted) void refreshQueue();
      return accepted;
    },
    [chatProps, input, isMutationAllowed, refreshQueue],
  );
  const resolveQueueImageSource = useCallback(
    (attachmentId: string) =>
      resolveHydratedChatImageSource(
        `/api/chat/media/${encodeURIComponent(attachmentId)}?session=${encodeURIComponent(sessionId)}`,
      ),
    [sessionId],
  );
  const continuationRecovery =
    activeTurn.continuationStatus === "reconnecting" ||
    activeTurn.continuationStatus === "stopped"
      ? {
          status: activeTurn.continuationStatus,
          error: activeTurn.continuationError,
          onRetry: activeTurn.retryContinuation,
        }
      : null;
  const latestAssistantMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "assistant") {
        return messages[index]?.id ?? null;
      }
    }
    return null;
  }, [messages]);
  const {
    selectedReviewComments,
    selectPromptArtifactReview,
    selectCanonicalTurnReview,
    toggleReviewCommentSelected,
    markReviewCommentsDispatching,
    markReviewCommentsDispatched,
    markReviewCommentsDispatchFailed,
  } = useGitReview();
  const showDebugPanel =
    import.meta.env.VITE_ENABLE_CHAT_DEBUG_PANEL === "true";
  const { providerModels } = useProviderStore(runId);
  const { refreshSession } = useAuth();
  const {
    reviewCommentError,
    changeInput: handleInputChangeWrapper,
    removeComment: handleRemoveReviewComment,
    submitWithComments: handleSubmitWithReviewComments,
  } = useReviewCommentSubmission({
    comments: selectedReviewComments,
    input,
    isLoading,
    error,
    append,
    handleInputChange,
    toggleSelected: toggleReviewCommentSelected,
    markDispatching: markReviewCommentsDispatching,
    markDispatched: markReviewCommentsDispatched,
    markDispatchFailed: markReviewCommentsDispatchFailed,
  });
  const submitComposer = useCallback(
    async (
      attachments?: ChatSubmitAttachments,
      delivery?: ComposerDelivery,
    ): Promise<boolean> => {
      if (!isMutationAllowed()) return false;
      if (input.trim() !== "/compact") {
        return handleSubmit(undefined, attachments, delivery);
      }
      const budget = lifecycleProjection?.contextBudget;
      if (
        !lifecycleProjection ||
        lifecycleProjection.terminal ||
        !budget ||
        budget.utilizationPercent < budget.warningThresholdPercent
      ) {
        return false;
      }
      await compactActiveTurn();
      handleInputChangeWrapper("");
      return true;
    },
    [
      compactActiveTurn,
      handleInputChangeWrapper,
      handleSubmit,
      input,
      isMutationAllowed,
      lifecycleProjection,
    ],
  );

  const conversationTurns = useMemo(
    () => buildConversationTurns(messages),
    [messages],
  );
  const modelLabel = useCallback(
    (modelId: string) => resolveModelLabel(modelId, providerModels),
    [providerModels],
  );
  const messageMetadataById = useMemo(() => {
    return buildTurnMessageMetadata(
      conversationTurns,
      debugEvents,
      modelLabel,
      mode === "plan" ? "Plan" : "Build",
    );
  }, [conversationTurns, debugEvents, mode, modelLabel]);
  const {
    pendingApproval,
    grantOptions,
    decisions: displayedApprovalDecisions,
    busyDecision: approvalBusyDecision,
    error: approvalError,
    resolve: resolveApprovalDecision,
  } = useApprovalController({
    lifecycleClient: mutationClient,
    lifecycleProjection,
    sessionId,
    isMutationAllowed,
  });
  const completedTurnReview = useCompletedTurnReview(
    lifecycleProjection,
    latestAssistantMessageId,
  );
  const hasImmediateUserSubmission = useMemo(
    () =>
      optimisticUserMessageId !== null &&
      messages.some((message) => message.id === optimisticUserMessageId),
    [messages, optimisticUserMessageId],
  );
  const {
    projections: historicalLifecycleProjections,
  } = useConversationLifecycleProjections(
    conversationTurns,
    lifecycleProjection?.turnId,
    undefined,
    sessionId,
  );
  const displayedProjection = useSettledTurnPreview(
    conversationTurns, conversationScope, lifecycleProjection, !activeTurn.isReplayReady && !activeRunLoading,
  );
  const lifecycleProjectionsByTurnId = useMemo(
    () =>
      mergeLifecycleProjections(
        historicalLifecycleProjections,
        {},
        displayedProjection,
      ),
    [historicalLifecycleProjections, displayedProjection],
  );
  const latestLifecycleProjection = useMemo(() => {
    if (lifecycleProjection) return lifecycleProjection;
    for (let index = conversationTurns.length - 1; index >= 0; index -= 1) {
      const turnId = conversationTurns[index]?.turnId;
      if (turnId && lifecycleProjectionsByTurnId[turnId]) {
        return lifecycleProjectionsByTurnId[turnId];
      }
    }
    return null;
  }, [conversationTurns, lifecycleProjection, lifecycleProjectionsByTurnId]);
  const {
    snapshots: changedFileSnapshotsByAssistantMessageId,
    artifacts: artifactSourcesByAssistantMessageId,
    loadChangedFileDiff,
    loadArtifactChangedFileDiff,
  } = useChangedFilesController({
    messages,
    runId,
    isLoading: activeTurn.isTransportPending,
    summaryStatus: lifecycleProjection?.terminal?.state ?? null,
    turnDiff: displayedProjection?.turnDiff ?? null,
    artifactIdentity: conversationScope,
  });
  const recoveryAdvice = getProviderRecoveryAdvice(error, scopeRecoveryError);
  const openProviderRecoverySurface = useCallback(() => {
    if (recoveryAdvice.recoveryTarget === "auth") {
      void refreshSession();
      return;
    }
    if (
      recoveryAdvice.recoveryTarget === "scope" ||
      recoveryAdvice.recoveryTarget === "general"
    ) {
      return;
    }
    dispatchOpenSettingsDialog(recoveryAdvice.recoveryTarget);
  }, [refreshSession, recoveryAdvice.recoveryTarget]);
  const canStop = activeRunLoading && !activeTurn.isTerminal && interruptAvailable;
  const chatErrorNotice: ChatErrorNoticeProps | null = mutationUnavailableReason
    ? { message: error?.startsWith("Stop not confirmed yet.") ? error : mutationUnavailableReason,
        remediation: canStop ? "Use Stop to cancel this attempt. Refresh checks its status without repeating work."
          : "Refresh to confirm the saved task status before continuing.",
        actionLabel: "Refresh saved status", onOpen: () => { activeTurn.retryContinuation(); void retryScopeRead(); } }
    : error
    ? {
        ...recoveryAdvice,
        message: error.startsWith("Stop not confirmed yet.")
          ? error
          : recoveryAdvice.message,
        onOpen:
          recoveryAdvice.recoveryTarget === "scope"
            ? retryScopeRead
            : recoveryAdvice.recoveryTarget === "general"
              ? undefined
              : openProviderRecoverySurface,
      }
    : null;

  useEffect(() => {
    if (recoveryAdvice.recoveryTarget !== "auth") {
      return;
    }
    void refreshSession();
  }, [recoveryAdvice.recoveryTarget, refreshSession]);
  const {
    chatEntries,
    terminalViewModel,
    showHeroComposer,
    isTranscriptHydrating,
    showSessionPlaceholder,
  } = useChatPresentation({
    messages,
    conversationTurns,
    hasHydrated:
      hasHydrated &&
      (!activeTurn.hasCanonicalTurn || activeTurn.isReplayReady),
    isLoading: activeRunLoading,
    hasPendingApproval: Boolean(pendingApproval),
    hasStartedSession,
    lifecycleProjection,
    lifecycleProjectionsByTurnId,
    initialPromptSubmission,
    hasImmediateUserSubmission,
  });
  const showStableSessionPlaceholder = useStableChatLoadingIndicator(
    showSessionPlaceholder,
    hasImmediateUserSubmission ||
      Boolean(initialPromptSubmission?.prompt.trim()),
  );
  useEffect(() => {
    onPresentationReadyChange?.(!showStableSessionPlaceholder);
  }, [onPresentationReadyChange, showStableSessionPlaceholder]);
  const workspaceControlsDisabledReason = mutationUnavailableReason ?? (pendingApproval
    ? "Resolve the pending approval before changing workspace controls."
    : activeRunLoading
      ? "Stop the current run before changing workspace controls."
      : isTranscriptHydrating ||
          !hasHydrated ||
          scopeRecoveryError ||
          continuationRecovery
        ? "Restore this chat before changing workspace controls."
        : undefined);
  // This conversation's draft/image owner has no cross-project handoff. Keep
  // its persisted project fixed; AgentSetup owns the draft-preserving picker.
  const projectUnavailableReason = "Start a new task to change projects.";
  const questionVisible = !mutationUnavailableReason && !pendingApproval && hasPendingQuestion(lifecycleProjection);
  const openSetup = useContext(SetupLauncher);
  const environments = conversationScope?.workspaceId && !questionVisible ? {
    project: { client: questionClient, openSetup, workspaceId: conversationScope.workspaceId,
      scopeKey: JSON.stringify([sessionId, runId, conversationScope.threadId]) },
    composer: { input, messages, onChange: handleInputChangeWrapper, disabled: Boolean(workspaceControlsDisabledReason) },
  } : undefined;
  const resumeNotice = resumeUnavailableMessage(activeTurn.projection, Boolean(conversationScope));
  const renderComposerControls = (layout: ComposerLayout) => (
    <TurnControls client={questionClient} scope={acceptingFollowUps && !mutationUnavailableReason &&
      mode !== "plan" ? conversationScope : null}>
    {questionVisible && <QuestionDock client={questionClient}
      onStop={activeRunLoading ? () => { if (isMutationAllowed()) stop(); } : undefined}
      projection={lifecycleProjection} canRespond={isMutationAllowed} />}
    {layout !== "hero" && environments && <CloudEnvironments {...environments} />}
    <ChatComposerControls
      questionVisible={questionVisible}
      layout={layout}
      workspaceBar={layout === "hero" ? (
        <WebComposerWorkspaceBar
          environments={environments}
          scopeKey={JSON.stringify([
            sessionId,
            runId,
            conversationScope?.workspaceId,
            conversationScope?.threadId,
          ])}
          projectName={projectName}
          onProjectClick={onProjectClick}
          projectUnavailableReason={projectUnavailableReason}
          disabledReason={workspaceControlsDisabledReason}
        />
      ) : undefined}
      error={chatErrorNotice}
      continuation={continuationRecovery}
      approval={{
        pending: pendingApproval,
        grantOptions,
        decisions: displayedApprovalDecisions,
        busyDecision: approvalBusyDecision,
        error: approvalError,
        onResolve: resolveApprovalDecision,
      }}
      input={input}
      onInputChange={handleInputChangeWrapper}
      onContinue={workspaceControlsDisabledReason ? undefined : async text => {
        if (!isMutationAllowed() || selectedReviewComments.length || isLoading || activeRunLoading) return false;
        const outcome = await append({ role: "user", content: text });
        return outcome.status === "accepted" || (outcome.status === "cancelled" && outcome.admission === "accepted");
      }}
      onSubmit={(attachments, delivery) =>
        !isMutationAllowed() ? Promise.resolve(false) : selectedReviewComments.length > 0
          ? handleSubmitWithReviewComments(delivery)
          : submitComposer(attachments, delivery)
      }
      onFollowUpSubmit={
        acceptingFollowUps && conversationScope && !mutationUnavailableReason
          ? (attachments, delivery) => submitFollowUp(attachments, delivery)
          : undefined
      }
      queuePanel={
        <ThreadInputQueuePanel
          mutationUnavailableReason={mutationUnavailableReason}
          isMutationAllowed={isMutationAllowed}
          queuingEnabled={composerPreferences.followUpBehavior === "queue"}
          onQueuingChange={(enabled) =>
            updateComposerPreferences({ followUpBehavior: enabled ? "queue" : "steer" })
          }
          snapshot={queue.snapshot}
          error={queue.error}
          onRetry={queue.refresh}
          active={activeRunLoading}
          resolveImageSource={resolveQueueImageSource}
          onUpdate={queue.update}
          onRemove={queue.remove}
          onSteer={queue.steer}
          onStart={async (itemId, version, revision) => {
            const expectedScope = conversationScope;
            if (!expectedScope || !isMutationAllowed(expectedScope)) return null;
            const receipt = await queue.start(itemId, version, revision);
            if (receipt?.status === "started") {
              chatProps.applyStartedQueueReceipt(receipt, expectedScope);
            }
            return receipt;
          }}
        />
      }
      canResume={Boolean(
        !mutationUnavailableReason && !activeRunLoading &&
        conversationScope &&
        activeTurn.projection?.terminal?.state === "interrupted" &&
        (activeTurn.projection.executionCapability === "conversation" ||
          (activeTurn.projection.workspaceSnapshotState === "captured" &&
            activeTurn.projection.resumeSnapshotAvailable === true)),
      )}
      resumeUnavailableMessage={resumeNotice}
      onResume={async () => {
        if (!isMutationAllowed()) return false;
        const projection = activeTurn.projection;
        if (
          projection?.terminal?.state === "interrupted" &&
          (projection.executionCapability === "conversation" ||
            (projection.workspaceSnapshotState === "captured" &&
              projection.resumeSnapshotAvailable === true))
        ) {
          return chatProps.resumeInterruptedTurn(projection.lastSequence);
        }
        return false;
      }}
      reviewComments={selectedReviewComments}
      onRemoveReviewComment={handleRemoveReviewComment}
      reviewCommentError={reviewCommentError}
      onStop={stop}
      canStop={canStop}
      isLoading={activeRunLoading || isTranscriptHydrating}
      sessionId={sessionId}
      runId={runId}
      mode={mode}
      onModeChange={onModeChange}
      hasMessages={messages.length > 0}
      onModelSelect={onModelSelect}
      repoTree={repoTree}
      isLoadingRepoTree={isLoadingRepoTree}
      repoTreeError={repoTreeError}
      retryRepoTree={retryRepoTree}
      permissionMode={permissionMode}
      onPermissionModeChange={onPermissionModeChange}
      contextBudget={latestLifecycleProjection?.contextBudget ?? null}
      usage={latestLifecycleProjection?.usage ?? null}
      onCompact={
        !mutationUnavailableReason && lifecycleProjection && !lifecycleProjection.terminal
          ? () => void compactActiveTurn()
          : undefined
      }
      onContextOpen={
        latestLifecycleProjection?.contextBudget && onContextOpen
          ? () =>
              onContextOpen(
                latestLifecycleProjection.contextBudget!,
                latestLifecycleProjection.usage,
              )
          : undefined
      }
    />
    </TurnControls>
  );

  const latestLifecycleSequence = latestLifecycleProjection?.lastSequence ?? 0;
  const latestMessage = messages.at(-1);
  useChatAutoScroll({
    activeRun: activeRunLoading,
    latestMessageKey: latestMessage
      ? `${latestMessage.id}:${latestMessage.role}`
      : null,
    lifecycleSequence: latestLifecycleSequence,
    placeholderVisible: showStableSessionPlaceholder && chatEntries.length === 0,
    scopeKey: `${sessionId}:${runId}`,
    scrollRef,
  });

  return (
    <ChatInterfaceView
      sidebarChatId={sessionId}
      ref={scrollRef}
      showHeroComposer={showHeroComposer}
      showProjectChip={false}
      projectName={projectName}
      onProjectClick={onProjectClick}
      projectUnavailableReason={workspaceControlsDisabledReason ?? projectUnavailableReason}
      showSessionPlaceholder={showStableSessionPlaceholder}
      placeholderError={chatErrorNotice}
      continuation={continuationRecovery}
      canStopPendingTurn={
        Boolean(conversationScope) && canStop
      }
      renderComposer={renderComposerControls}
      composerShowsResumeNotice={Boolean(resumeNotice)}
      debugPanel={
        showDebugPanel ? <ChatDebugPanel events={debugEvents} /> : null
      }
      resolveHydratedImageSource={resolveHydratedChatImageSource}
      loadArtifactContent={loadArtifactContent}
      chatEntries={chatEntries}
      hydrationStatus={hydrationStatus}
      hydrationError={hydrationError ?? null}
      retryHydration={retryHydration}
      workspaceId={conversationScope?.workspaceId ?? null}
      threadId={conversationScope?.threadId ?? null}
      runAttemptId={conversationScope?.runAttemptId ?? null}
      artifactIdentity={conversationScope}
      messageMetadataById={messageMetadataById}
      modeLabel={mode === "plan" ? "Plan" : "Build"}
      resolveModelLabel={modelLabel}
      onArtifactOpen={onArtifactOpen}
      onReviewOpen={onReviewOpen}
      snapshots={changedFileSnapshotsByAssistantMessageId}
      artifacts={artifactSourcesByAssistantMessageId}
      loadChangedFileDiff={loadChangedFileDiff}
      selectPromptArtifactReview={selectPromptArtifactReview}
      selectCanonicalTurnReview={selectCanonicalTurnReview}
      terminalViewModel={terminalViewModel}
      terminalReviewFiles={terminalViewModel ? completedTurnReview.files : []}
      terminalTurnDiff={lifecycleProjection?.turnDiff ?? null}
      loadArtifactChangedFileDiff={loadArtifactChangedFileDiff}
      loadCompletedTurnFileDiff={completedTurnReview.loadFileDiff}
      completedTurnReview={completedTurnReview}
      lifecycleProjection={lifecycleProjection}
      onUserMessageEdit={chatProps.reviseTurn}
      pendingWorkflow={awaitingCanonicalLifecycle}
    />
  );
}
