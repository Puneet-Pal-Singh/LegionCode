import { useDesktopWorkerHost } from "./useDesktopCloudWorkers";
import { TurnControls } from "@legioncode/client-ui";
import { useDesktopSavedRead } from "./DesktopSavedRead";
import {
  ApprovalDock,
  QuestionDock, CloudWorkerHost,
  hasPendingChatExchange,
  hasPendingQuestion,
  ChatErrorNotice,
  ChatInterfaceView,
  ConversationContinuationNotice,
  buildChatEntries,
  useChatAutoScroll,
  useCompletedTurnReview,
  useHostedNativeConversation,
  type HostedNativeConversationBinding,
  type HostedNativeDraft,
} from "@legioncode/client-ui";
import { AppServerClientError, collectLifecycleTurnDiffFiles, projectApprovalPresentation, type AppServerClient } from "@legioncode/sdk";
import type {
  HostedRecoveredSavedPublicationRequest,
  HostedSavedCommitRecoveryRequest,
  HostedSavedCommitRecoveryResult,
  HostedSavedCommitRequest,
  HostedSavedCommitResult,
  HostedSavedCommitTarget,
  HostedSavedPublicationRequest,
  HostedSavedPublicationResult,
} from "@legioncode/app-server/protocol";
import type { ApprovalGrantScope, GetTurnDiffResponse, HostedSession, TurnDiffPayload } from "@repo/platform-protocol";
import type { ApprovalDecisionKind, FileStatus } from "@repo/shared-types";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDesktopHostedInputQueue, type DesktopHostedInputQueueControls, type DesktopHostedInputQueueCustody } from "./DesktopHostedInputQueue";
import { useDesktopHostedImagePreviews } from "./useDesktopHostedImagePreviews";

export type DesktopHostedConversationController = ReturnType<typeof useHostedNativeConversation>;

/** A second client can admit another turn without changing the run ID. The
 * session list is an invalidation signal only. Read the scope and transcript
 * together through their existing owner, leaving local delivery untouched. */
function useRemoteTurnRefresh(
  scopeKey: string,
  session: HostedSession,
  controller: DesktopHostedConversationController,
  ready: boolean,
) {
  const status = session.status;
  // A lost worker retains the active run for replay and Stop.
  const disconnected = session.status === "failed" && session.activeRunId !== null;
  const terminal = session.lastTerminalTurnId ?? null;
  const question = session.waitingForInputTurnId ?? null;
  const observed = useRef({ scopeKey, status, disconnected, terminal, question });
  useEffect(() => {
    const previous = observed.current;
    const next = { scopeKey, status, disconnected, terminal, question };
    if (previous.scopeKey !== scopeKey) {
      observed.current = next;
      return;
    }
    // Defer changes seen while hidden or during a local reservation. Do not
    // consume them until the current reader and submission are both settled.
    if (!ready || controller.loading || !controller.historyReady || controller.isSubmitting ||
        controller.pendingDraft || controller.isStopping) return;
    const scope = controller.scope;
    const projection = controller.activeProjection;
    const stopped = controller.recoveryRequired || controller.continuationStatus === "stopped";
    if (scope && !projection && !stopped) return;
    observed.current = next;

    const running = status === "running" || status === "waiting_for_approval";
    const terminalChanged = terminal && terminal !== previous.terminal;
    // Consecutive turns can both look running if one ends between list reads.
    const successor = running && terminalChanged && terminal === scope?.turnId;
    const newTerminal = terminalChanged &&
      !controller.projections[terminal]?.terminal && (terminal !== scope?.turnId || stopped);
    const newQuestion = question && question !== previous.question && question !== scope?.turnId;
    const started = running && status !== previous.status && (!scope || projection?.terminal || stopped);
    if (newTerminal || newQuestion || successor || started ||
        (disconnected && !previous.disconnected && !controller.recoveryRequired)) {
      controller.reload();
    }
  }, [scopeKey, status, disconnected, terminal, question, ready, controller]);
}

type AvailableCommitTarget = Extract<HostedSavedCommitTarget, { state: "available" }>;
type PublicationRequest = HostedSavedPublicationRequest | HostedRecoveredSavedPublicationRequest;
type PublicationIntent = Exclude<PublicationRequest, { action: "lookup" }>;
export interface DesktopHostedReviewTurn {
  readonly turnId: string;
  readonly files: FileStatus[];
  readonly error: string | null;
  readonly readDiff: () => Promise<GetTurnDiffResponse>;
  readonly savedCommit?: {
    target(diff: TurnDiffPayload): Promise<HostedSavedCommitTarget>;
    canCommit(): boolean;
    readConfirmedIntent(target: AvailableCommitTarget): HostedSavedCommitRequest | undefined;
    commit(input: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
    lookup(input: HostedSavedCommitRequest): Promise<HostedSavedCommitResult>;
    recover?(target: AvailableCommitTarget): Promise<HostedSavedCommitRecoveryResult>;
    publication?: {
      readIntent(input: HostedSavedCommitRecoveryRequest): PublicationIntent | undefined;
      run?(input: HostedSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
      runRecovered?(input: HostedRecoveredSavedPublicationRequest): Promise<HostedSavedPublicationResult>;
    };
  };
}

export function isHostedSavedCommitAuthorRejection(error: unknown): boolean {
  return error instanceof AppServerClientError && error.code === "server_error" &&
    error.method === "git/commitHostedSavedArtifact" && error.serverError?.code === "conflict" &&
    error.serverError.statusCode === 409 && "operationCode" in error.serverError &&
    error.serverError.operationCode === "COMMIT_IDENTITY_REQUIRED" && error.serverError.retryable === false;
}

function savedCommitIntentKey(
  workspaceId: HostedSession["workspaceId"],
  input: HostedSavedCommitRecoveryRequest,
) {
  return JSON.stringify([workspaceId, input.sessionId, input.turnId, input.artifactId, input.artifactSha256]);
}

/** Keep approved inputs in the account workspace while individual reviews close and reopen. */
export function useDesktopHostedSavedReviewCustody(accountKey: string | null) {
  const custody = useMemo(() => ({
    active: false,
    commitIntents: new Map<string, HostedSavedCommitRequest>(),
    publicationIntents: new Map<string, PublicationIntent>(),
    pendingPublications: new Set<string>(),
  }), [accountKey]);
  useLayoutEffect(() => {
    custody.active = accountKey !== null;
    return () => {
      custody.active = false;
      custody.commitIntents.clear();
      custody.publicationIntents.clear();
      custody.pendingPublications.clear();
    };
  }, [custody, accountKey]);
  return custody;
}

export interface DesktopHostedComposerContext extends DesktopHostedInputQueueControls {
  readonly layout: "hero" | "docked";
  readonly controller: DesktopHostedConversationController;
  readonly composerHidden: boolean;
}
export interface DesktopHostedConversationProps {
  readonly client: AppServerClient;
  readonly binding: HostedNativeConversationBinding;
  readonly session: HostedSession;
  readonly runId: string;
  /** Account/session readiness only; changing placement visibility must not detach execution. */
  readonly enabled?: boolean;
  readonly canFinishSubmission?: (sessionId: string, draftId: string) => boolean;
  readonly submissionLocked: boolean;
  readonly awaitingMessageId: string | null;
  readonly active: boolean;
  readonly projectName?: string;
  readonly cloudSetup?: boolean;
  readonly renderComposer: (context: DesktopHostedComposerContext) => ReactNode;
  readonly onReviewTurn?: (turn: DesktopHostedReviewTurn) => void;
  readonly onLatestSavedReview?: (turn: DesktopHostedReviewTurn | null) => void;
  /** Observe the current controller through a host ref; submission intent stays with the host. */
  readonly onControllerReady?: (controller: DesktopHostedConversationController | null) => void;
  readonly onAcceptedDraft: (draft: HostedNativeDraft) => void;
  readonly onSessionRefresh: () => void | Promise<unknown>;
  readonly onPullRequestPublished?: () => void;
  readonly inputQueueCustody: DesktopHostedInputQueueCustody;
  readonly savedReviewCustody: ReturnType<typeof useDesktopHostedSavedReviewCustody>;
}

/** Hosted transport/controller bindings only; shared components own the presentation. */
export function DesktopHostedConversation({
  client, binding, session, runId, enabled = true, active, projectName, cloudSetup, canFinishSubmission, submissionLocked, awaitingMessageId,
  renderComposer, onReviewTurn, onLatestSavedReview, onControllerReady, onAcceptedDraft, onSessionRefresh, onPullRequestPublished, inputQueueCustody, savedReviewCustody,
}: DesktopHostedConversationProps) {
  const controller = useHostedNativeConversation({ client, binding, session, runId, enabled, canFinishSubmission });
  const imagePreviews = useDesktopHostedImagePreviews(client, session.id, { messages: controller.canonicalMessages });
  const queue = useDesktopHostedInputQueue({ custody: inputQueueCustody, client, session, controller, active,
    bindingKey: JSON.stringify([binding.target, binding.accountId, binding.generation,
      session.workspaceId, session.id]),
    onAcceptedDraft, onSessionRefresh,
  });
  const scopeKey = JSON.stringify([binding.target, binding.accountId, binding.generation,
    session.id, session.workspaceId, session.threadId, runId]);
  useRemoteTurnRefresh(scopeKey, session, controller,
    enabled && active && !session.archivedAt && !submissionLocked && !queue.pendingDelivery);
  const ready = useRef(onControllerReady);
  ready.current = onControllerReady;
  useEffect(() => { onControllerReady?.(controller); }, [controller, onControllerReady]);
  useEffect(() => () => { ready.current?.(null); }, []);

  const projection = controller.activeProjection;
  const entries = useMemo(() => buildChatEntries(controller.conversationTurns,
    controller.projections, projection?.turnId ?? null),
  [controller.conversationTurns, controller.projections, projection?.turnId]);
  const rootMessageId = controller.conversationTurns.find((turn) => turn.turnId === projection?.turnId)
    ?.userMessage?.id ?? null;
  const review = useCompletedTurnReview(projection, rootMessageId);
  const mutationsAllowed = controller.isMutationAllowed();
  const approval = projection?.terminal || controller.recoveryRequired ? null : projection?.pendingApproval ?? null;
  const approvalVisible = Boolean(active && mutationsAllowed && controller.historyReady && !controller.loading && approval);
  const workerHost = useDesktopWorkerHost("cloud", session.workspaceId, null, active);
  const questionVisible = active && mutationsAllowed && controller.historyReady && !controller.loading &&
    !controller.recoveryRequired && hasPendingQuestion(projection);
  const composerHidden = approvalVisible || (questionVisible && !hasPendingChatExchange(projection));
  const approvalKey = approval && controller.scope
    ? JSON.stringify([scopeKey, controller.scope.turnId, controller.scope.runAttemptId, approval.approvalId]) : null;
  const reviewScope = useMemo(() => ({ active, enabled, client, scopeKey, savedReviewCustody }),
    [active, enabled, client, scopeKey, savedReviewCustody]);
  const mountedReview = useRef<typeof reviewScope | null>(null);
  useLayoutEffect(() => {
    mountedReview.current = reviewScope;
    return () => { if (mountedReview.current === reviewScope) mountedReview.current = null; };
  }, [reviewScope]);
  const current = useRef({ active, scopeKey, approvalKey, controller, client, reviewScope });
  current.current = { active, scopeKey, approvalKey, controller, client, reviewScope };
  const { commitIntents, publicationIntents, pendingPublications } = savedReviewCustody;
  const buildReview = useCallback((turnId: string, files: FileStatus[], error: string | null): DesktopHostedReviewTurn => {
    const intentKey = (input: Parameters<typeof savedCommitIntentKey>[1]) =>
      savedCommitIntentKey(session.workspaceId, input);
    function currentController() {
      const view = current.current;
      return savedReviewCustody.active && reviewScope.active && reviewScope.enabled &&
        mountedReview.current === reviewScope && view.reviewScope === reviewScope ? view.controller : null;
    }
    function assertCurrent() {
      const owner = currentController();
      if (!owner) throw new DOMException("The cloud review changed.", "AbortError");
      return owner;
    }
    const { getHostedSavedCommitTarget, commitHostedSavedArtifact, lookupHostedSavedCommit,
      recoverHostedSavedCommit, publishHostedSavedArtifact, publishRecoveredHostedSavedArtifact } = client;
    async function runPublication(
      input: PublicationRequest,
      dispatch: (original: PublicationIntent | undefined) => Promise<HostedSavedPublicationResult>,
    ): Promise<HostedSavedPublicationResult> {
      const owner = assertCurrent();
      if (input.sessionId !== session.id || input.turnId !== turnId) return { state: "unavailable" };
      const key = intentKey(input);
      const original = publicationIntents.get(key);
      if (original && (original.commitSha !== input.commitSha || original.base.sha !== input.base.sha ||
          original.base.branch !== input.base.branch || original.base.owner !== input.base.owner ||
          original.base.repository !== input.base.repository)) return { state: "unavailable" };
      if (pendingPublications.has(key) || (input.action === "publish" && original))
        throw new Error("Check the original draft PR result.");
      if (input.action !== "lookup") {
        if (!owner.isMutationAllowed()) throw new Error("The Cloud review cannot create a draft now.");
        if (!original) publicationIntents.set(key, input);
      }
      pendingPublications.add(key);
      try {
        const result = await dispatch(original);
        if (result.state === "published" && result.commitSha === input.commitSha)
          onPullRequestPublished?.();
        assertCurrent();
        return result;
      } finally {
        pendingPublications.delete(key);
      }
    }
    const savedCommit: DesktopHostedReviewTurn["savedCommit"] = getHostedSavedCommitTarget &&
      commitHostedSavedArtifact && lookupHostedSavedCommit ? {
        async target(diff) {
          assertCurrent();
          if (diff.turnId !== turnId) return { state: "unavailable" };
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(diff)));
          const artifactSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
          assertCurrent();
          const result = await getHostedSavedCommitTarget.call(client, { sessionId: session.id, turnId: diff.turnId, artifactSha256 });
          assertCurrent();
          return result.state === "available" && (result.sessionId !== session.id ||
            result.turnId !== turnId || result.artifactSha256 !== artifactSha256) ? { state: "unavailable" } : result;
        },
        canCommit: () => currentController()?.isMutationAllowed() === true,
        readConfirmedIntent: (target) => currentController()
          ? commitIntents.get(intentKey(target)) : undefined,
        async commit(input) {
          if (!assertCurrent().isMutationAllowed() || input.sessionId !== session.id || input.turnId !== turnId)
            throw new Error("The cloud review cannot commit now.");
          const key = intentKey(input);
          if (commitIntents.has(key)) throw new Error("Check the original saved commit result.");
          commitIntents.set(key, input);
          const result = await commitHostedSavedArtifact.call(client, input).catch((error: unknown) => {
            if (isHostedSavedCommitAuthorRejection(error) && commitIntents.get(key) === input)
              commitIntents.delete(key);
            throw error;
          });
          assertCurrent();
          return result;
        },
        async lookup(input) {
          assertCurrent();
          if (input.sessionId !== session.id || input.turnId !== turnId) return { state: "unavailable" };
          const result = await lookupHostedSavedCommit.call(client, input);
          assertCurrent();
          if (result.state === "pending" || result.state === "reconciliation_required") {
            const key = intentKey(input);
            if (!commitIntents.has(key)) commitIntents.set(key, input);
          }
          return result;
        },
        ...(recoverHostedSavedCommit ? { async recover(target: AvailableCommitTarget): Promise<HostedSavedCommitRecoveryResult> {
          assertCurrent();
          const { sessionId, turnId: targetTurnId, artifactId, artifactSha256, branch } = target;
          if (sessionId !== session.id || targetTurnId !== turnId || commitIntents.has(intentKey(target)))
            return { state: "unavailable" };
          const result = await recoverHostedSavedCommit.call(client, { sessionId, turnId: targetTurnId, artifactId, artifactSha256 });
          assertCurrent();
          return result.state === "committed" && result.branch !== branch ? { state: "unavailable" } : result;
        } } : {}),
        ...(publishHostedSavedArtifact || publishRecoveredHostedSavedArtifact ? { publication: {
          readIntent: (input: HostedSavedCommitRecoveryRequest) => currentController()
            ? publicationIntents.get(intentKey(input)) : undefined,
          ...(publishHostedSavedArtifact ? { run: (input: HostedSavedPublicationRequest) =>
            runPublication(input, (original) => publishHostedSavedArtifact.call(client,
              original && "authorName" in original ? { ...original, action: input.action }
                : { ...input, draft: original?.draft ?? input.draft })),
          } : {}),
          ...(publishRecoveredHostedSavedArtifact ? { runRecovered: (input: HostedRecoveredSavedPublicationRequest) =>
            runPublication(input, (original) => publishRecoveredHostedSavedArtifact.call(client,
              input.action === "lookup" ? input : { ...input, draft: original?.draft ?? input.draft })),
          } : {}),
        } } : {}),
      } : undefined;
    return {
      turnId, files, error,
      async readDiff() {
        const result = await assertCurrent().readTurnDiff(turnId);
        assertCurrent();
        return result;
      },
      ...(savedCommit ? { savedCommit } : {}),
    };
  }, [client, commitIntents, onPullRequestPublished, pendingPublications, publicationIntents, reviewScope, savedReviewCustody,
    session.id, session.workspaceId]);
  const { conversationTurns, projections, historyReady } = controller;
  const committedArtifactLoader = useRef<((key: string, signal?: AbortSignal) => Promise<string>) | undefined>(undefined);
  const loadArtifactContent = useMemo(() => {
    if (!active || !enabled || !historyReady) return undefined;
    async function load(key: string, signal?: AbortSignal): Promise<string> {
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (committedArtifactLoader.current !== load) {
          throw new DOMException("The cloud task changed before its saved file could load.", "AbortError");
        }
      };
      assertCurrent();
      // Main owns the original IPC read through settlement. An obsolete preview discards its result.
      const result = await client.getCodeArtifactContent({ sessionId: session.id, key });
      assertCurrent();
      return result.content;
    }
    return load;
  }, [active, client, enabled, historyReady, scopeKey, session.id]);
  useLayoutEffect(() => {
    committedArtifactLoader.current = loadArtifactContent;
    return () => { committedArtifactLoader.current = undefined; };
  }, [loadArtifactContent]);
  const latestSavedReview = useMemo(() => {
    if (!active || !historyReady) return null;
    for (let index = conversationTurns.length - 1; index >= 0; index--) {
      const turnId = conversationTurns[index]!.turnId;
      if (!turnId) continue;
      const saved = projections[turnId];
      if (!saved?.terminal || saved.executionCapability === "conversation") continue;
      const captured = saved.workspaceSnapshotState === "captured" && saved.turnDiff?.turnId === turnId;
      return buildReview(turnId, captured ? collectLifecycleTurnDiffFiles(saved) : [],
        captured ? null : "Saved changes are unavailable for this reply.");
    }
    return null;
  }, [active, buildReview, conversationTurns, historyReady, projections]);
  useEffect(() => { onLatestSavedReview?.(latestSavedReview); }, [latestSavedReview, onLatestSavedReview]);
  const [decision, setDecision] = useState<{ key: string; value: ApprovalDecisionKind } | null>(null);
  const [commandError, setCommandError] = useState<{ key: string; message: string } | null>(null);
  const decisionRequest = useRef<{ key: string; operation: Promise<void> } | null>(null);
  const decisions = useMemo(() => [...new Set(approval?.options.flatMap((option): ApprovalDecisionKind[] => {
    switch (option.id) {
      case "approve": case "allow_once": return ["allow_once"];
      case "allow_matching_in_chat": return ["allow_persistent_rule"];
      case "deny": return ["deny"];
      case "cancel": case "abort": return ["abort"];
      default: return [];
    }
  }) ?? [])], [approval]);
  const presentation = approval ? projectApprovalPresentation(approval) : null;

  const resolveApproval = (value: ApprovalDecisionKind, grantScope?: ApprovalGrantScope): Promise<void> => {
    if (!approval || !approvalKey || !current.current.active || current.current.approvalKey !== approvalKey ||
        !current.current.controller.isMutationAllowed()) {
      return Promise.resolve();
    }
    if (decisionRequest.current?.key === approvalKey) return decisionRequest.current.operation;
    const key = approvalKey;
    setDecision({ key, value });
    setCommandError(null);
    const operation = current.current.controller.decideApproval({
      approvalId: approval.approvalId,
      decision: value === "deny" ? "denied" : value === "abort" ? "cancelled" : "approved",
      ...(value === "allow_persistent_rule" ? { grantScope } : {}),
    }).catch((error: unknown) => {
      if (current.current.approvalKey === key) setCommandError({ key,
        message: error instanceof Error ? error.message : "The approval decision could not be confirmed." });
    }).finally(() => {
      if (decisionRequest.current?.operation === operation) decisionRequest.current = null;
      setDecision((pending) => pending?.key === key ? null : pending);
    });
    decisionRequest.current = { key, operation };
    return operation;
  };
  const stopFromApproval = () => {
    if (!current.current.active || !approvalKey || current.current.approvalKey !== approvalKey ||
        !current.current.controller.isMutationAllowed()) return;
    const key = approvalKey;
    setCommandError(null);
    void current.current.controller.stop().catch((error: unknown) => {
      if (current.current.approvalKey === key) setCommandError({ key,
        message: error instanceof Error ? error.message : "Stop settlement could not be confirmed." });
    });
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const lastEntry = entries.at(-1);
  const executionActive = Boolean(!controller.recoveryRequired && projection && projection.lastSequence > 0 && !projection.terminal);
  useChatAutoScroll({ activeRun: active && executionActive,
    followOnMessageChange: controller.isSubmitting && lastEntry?.kind === "message" &&
      lastEntry.message.id === controller.pendingDraft?.id,
    latestMessageKey: lastEntry ? lastEntry.kind === "message" ? lastEntry.message.id : lastEntry.key : null,
    lifecycleSequence: projection?.lastSequence ?? 0,
    placeholderVisible: !active || (controller.loading && !controller.historyReady && entries.length === 0),
    scopeKey, scrollRef });
  const showHeroComposer = controller.historyReady && !controller.loading && entries.length === 0;
  const awaitingMessage = awaitingMessageId !== null && !controller.isSubmitting &&
    (!controller.pendingDraft || controller.pendingDraft.id === awaitingMessageId);
  const deliveryError = awaitingMessage && controller.deliveryErrorDraftId === awaitingMessageId
    ? null : controller.deliveryError;
  const reader = useDesktopSavedRead();
  const unavailableArtifact = async (): Promise<never> => {
    throw new Error("Open this reply's captured canonical changes to review its files.");
  };
  const continuation = !controller.recoveryRequired &&
    (controller.continuationStatus === "reconnecting" || controller.continuationStatus === "stopped")
    ? { status: controller.continuationStatus, onRetry: controller.reload } : null;
  const stopPendingTurn = () => {
    const selected = current.current;
    if (!selected.active || selected.scopeKey !== scopeKey || !selected.controller.canStop) return;
    return selected.controller.stop();
  };

  return <CloudWorkerHost.Provider value={workerHost}><ChatInterfaceView
    sidebarChatId={session.id}
    onArtifactOpen={active ? reader?.open : undefined}
    ref={scrollRef}
    workspaceId={controller.scope?.workspaceId ?? controller.workspaceContext?.workspaceId ?? session.workspaceId}
    threadId={controller.scope?.threadId ?? controller.workspaceContext?.threadId ?? session.threadId}
    runAttemptId={controller.scope?.runAttemptId ?? null}
    showHeroComposer={showHeroComposer}
    showProjectChip={false}
    cloudSetup={cloudSetup} projectName={projectName}
    showSessionPlaceholder={controller.loading && !controller.historyReady}
    placeholderError={controller.historyError ? {
      message: controller.historyError, remediation: "Read this cloud task's saved history before continuing.",
      actionLabel: "Reload saved history", onOpen: controller.reload,
    } : null}
    continuation={continuation}
    canStopPendingTurn={active && controller.canStop}
    renderComposer={(layout) => <TurnControls client={client} projection={projection} scope={active && mutationsAllowed &&
      session.mode !== "plan" && !controller.recoveryRequired && projection && !projection.terminal &&
      projection.turnId === controller.scope?.turnId ? controller.scope : null}>
      {controller.recoveryRequired ? <ChatErrorNotice
        message="The Cloud worker disconnected. This task was not restarted."
        remediation="Use Stop to cancel this attempt. Refresh checks its status without repeating work."
        actionLabel="Refresh saved status" onOpen={controller.reload} /> : null}
      {awaitingMessage ? <ChatErrorNotice
        message="The turn started. Your draft is kept until its message appears in saved history."
        actionLabel="Reload saved history" onOpen={controller.historyError || controller.recoveryRequired ? undefined : controller.reload} /> : null}
      {deliveryError ? <ChatErrorNotice message={deliveryError}
        remediation={awaitingMessage ? undefined : "Read saved history to check the current status."}
        actionLabel="Reload saved history" onOpen={awaitingMessage ? undefined : controller.reload} /> : null}
      {controller.historyError && showHeroComposer ? <ChatErrorNotice message={controller.historyError}
        remediation="Your draft is retained. Read saved history before continuing."
        actionLabel="Reload saved history" onOpen={controller.reload} /> : null}
      {continuation ? <ConversationContinuationNotice status={continuation.status}
        error={controller.continuationError} onRetry={controller.reload} /> : null}
      {approvalVisible && approval && approvalKey ? <ApprovalDock
        requireExplicitChoice={!!controller.commitReview}
        key={approvalKey}
        question={approval.question}
        categoryLabel={presentation?.available ? presentation.execution.kind === "files" ? "File change" : "Terminal" : "Cloud action"}
        title={presentation?.title}
        command={controller.commitReview?.text ?? presentation?.command}
        grantOptions={approval.options}
        decisions={decisions.filter(option => !controller.commitReview || option === "deny" || option === "abort" ||
          (option === "allow_once" && !!controller.commitReview.acknowledgment))}
        busyDecision={decision?.key === approvalKey ? decision.value : null}
        error={commandError?.key === approvalKey ? commandError.message
          : decisions.length === 0 ? "This request has no supported decision option. Stop remains available." : null}
        onResolve={resolveApproval}
        onStop={stopFromApproval}
        canStop={mutationsAllowed && controller.canStop}
      /> : null}
      {questionVisible &&
        <QuestionDock workerHost={workerHost} client={client} projection={projection}
          onStop={controller.canStop ? stopPendingTurn : undefined}
          canRespond={() => current.current.active && current.current.scopeKey === scopeKey &&
            current.current.controller.isMutationAllowed()} />}
      <div hidden={composerHidden}>
        {renderComposer({ layout, controller, composerHidden, ...queue })}
      </div>
    </TurnControls>}
    debugPanel={<>{controller.historicalReplayError ? <ChatErrorNotice
      message={controller.historicalReplayError}
      remediation="An earlier saved workflow could not be loaded."
      actionLabel="Reload saved history" onOpen={controller.reload} /> : null}
      {imagePreviews.error ? <ChatErrorNotice message={imagePreviews.error}
        remediation="Load the saved image again from this hosted conversation."
        actionLabel="Retry image previews" onOpen={imagePreviews.retry} /> : null}</>}
    resolveHydratedImageSource={imagePreviews.resolveSource}
    loadArtifactContent={loadArtifactContent}
    chatEntries={entries}
    hydrationStatus={controller.loading ? "loading" : controller.historyError ? "failed" : entries.length ? "readable" : "empty"}
    hydrationError={controller.historyError}
    retryHydration={controller.reload}
    messageMetadataById={{}}
    modeLabel={session.mode === "plan" ? "Plan" : session.mode === "build" ? "Build" : "Mode unavailable"}
    resolveModelLabel={String}
    snapshots={{}}
    artifacts={{}}
    loadChangedFileDiff={unavailableArtifact}
    selectPromptArtifactReview={() => {}}
    selectCanonicalTurnReview={(source) => {
      const captured = controller.projections[source.turnId];
      if (!current.current.active || current.current.scopeKey !== scopeKey || !captured?.terminal ||
          captured.workspaceSnapshotState !== "captured" || captured.turnDiff?.turnId !== source.turnId) return;
      onReviewTurn?.(buildReview(source.turnId, source.files, source.error));
    }}
    terminalViewModel={null}
    terminalReviewFiles={review.files}
    terminalTurnDiff={projection?.turnDiff ?? null}
    loadArtifactChangedFileDiff={unavailableArtifact}
    loadCompletedTurnFileDiff={review.loadFileDiff}
    completedTurnReview={review}
    lifecycleProjection={projection}
    hostedReceipt={controller.hostedReceipt}
    pendingWorkflow={Boolean(!controller.restoringTerminal && !controller.recoveryRequired && controller.scope && !projection && !controller.historyError && controller.continuationStatus !== "stopped")}
  /></CloudWorkerHost.Provider>;
}
