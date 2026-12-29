import { CommitReviewSchema } from "@repo/shared-types";
import { useCommitReview } from "../approval/useCommitReview.js";
import { previewSavedAnswers } from "../chat-interface/chatEntries.js";
import { beginReplyTiming } from "../firstReplyTiming.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildConversationTurns,
  dispatchHostedConversationSubmission,
  sameConversationScope,
  settledTurnCache,
  findSubmissionAttempt,
  interruptAndAwaitTerminal,
  mergeLifecycleProjections,
  hasSubmissionReceipt,
  RunIdSchema,
  submitConversationMessage,
  TurnIdSchema,
  type ConversationScope,
  type SubmissionAttempt,
  type SubmissionOutcome,
} from "@legioncode/sdk";
import {
  ChatRequestBodySchema,
  userIdFromExternalId,
  type GetTurnDiffResponse,
  type SubmitLifecycleApprovalRequest,
  type ReplayLifecycleEventsResponse,
} from "@repo/platform-protocol";
import { useConversationTurnLifecycle } from "../chat-interface/useConversationTurnLifecycle.js";
import type { Message } from "@ai-sdk/react";
import {
  assertHostedFirstTurnRepository,
  assertHostedFirstTurnRepositoryIdentity,
  captureHostedNativeDraft,
  hostedConversationIdentity,
  hostedConversationScope,
  hostedLifecycleClient,
  hostedNativeRequest,
  hostedSubmissionClient,
  type HostedConversationIdentity,
  type HostedNativeConversationOptions,
  type HostedNativeDraft,
} from "./hostedNativeConversation.js";
import { useHostedSubmissionReceipt } from "./useHostedSubmissionReceipt.js";
import { useHostedConversationHistory } from "./useHostedConversationHistory.js";
import { HostedRecoveryObservation } from "./hostedRecoveryObservation.js";
import { buildChatAppendMessage } from "../chatImageAttachments.js";

type ApprovalDecision = Pick<SubmitLifecycleApprovalRequest, "approvalId" | "decision" | "grantScope">;
type ApprovalCommand = { readonly decision: ApprovalDecision; readonly operation: Promise<void> };
type Owner = { readonly identity: HostedConversationIdentity; readonly controller: AbortController };
interface DeliveryState {
  readonly identity: HostedConversationIdentity;
  readonly scope: ConversationScope | null;
  readonly acceptedScope: ConversationScope | null;
  readonly pendingDraft: HostedNativeDraft | null;
  readonly optimisticDraft: HostedNativeDraft | null;
  readonly optimisticScope: ConversationScope | null;
  readonly fingerprint: string | null;
  readonly error: { readonly message: string; readonly draftId?: string } | null;
  readonly submitting: boolean;
  readonly stopping: boolean;
}

/** Shared hosted Native controller. The injected client owns transport and authentication. */
export function useHostedNativeConversation(options: HostedNativeConversationOptions) {
  const { client, session, binding, runId, enabled } = options;
  const identity = useMemo(() => hostedConversationIdentity(options), [
    client, binding.target, binding.accountId, binding.generation, session.id, session.userId,
    session.workspaceId, session.threadId, session.archivedAt, runId, enabled,
  ]);
  const current = useRef(identity);
  current.current = identity;
  const owner = useRef<Owner | null>(null);
  const attempt = useRef<{ owner: Owner; attempt: SubmissionAttempt } | null>(null);
  const command = useRef<Promise<SubmissionOutcome> | null>(null);
  const stopCommand = useRef<Promise<void> | null>(null);
  const approvalCommand = useRef<ApprovalCommand | null>(null);
  const recoveryObserverRef = useRef<HostedRecoveryObservation | null>(null);
  if (!recoveryObserverRef.current) recoveryObserverRef.current = new HostedRecoveryObservation();
  const recoveryObserver = recoveryObserverRef.current;
  recoveryObserver.setIdentity(identity);
  const observedTerminal = useRef<{ identity: HostedConversationIdentity; eventId: string } | null>(null);
  const [delivery, setDelivery] = useState<DeliveryState | null>(null);
  // Restore the authenticated attempt before starting its single replay.
  const history = useHostedConversationHistory(identity, client);
  const receipt = useHostedSubmissionReceipt(identity.enabled ? JSON.stringify([binding.target, binding.accountId]) : null,
    identity.sessionId, history.messages);
  const visibleDelivery = identity.enabled && delivery?.identity === identity ? delivery : null;
  // A local reservation bridges admission to saved history. Once that exact
  // source user message is canonical, the server's current scope wins, including
  // a later turn started by another client. Older reads cannot acknowledge a
  // newer reservation because they lack its client message ID and turn identity.
  const deliveredScope = visibleDelivery?.optimisticScope;
  const deliveredDraft = visibleDelivery?.optimisticDraft;
  const deliveryAcknowledged = Boolean(deliveredScope && deliveredDraft &&
    !visibleDelivery.submitting && history.scope &&
    hasSubmissionReceipt(history.messages, deliveredDraft.id, deliveredScope));
  const scopeCandidate = deliveryAcknowledged ? history.scope : visibleDelivery?.scope ?? history.scope;
  const scope = recoveryObserver.selectScope(identity, scopeCandidate);
  const observeReplay = useCallback((page: ReplayLifecycleEventsResponse) => {
    recoveryObserver.observeReplay(identity, page);
  }, [identity, recoveryObserver]);
  // A terminal transcript refresh preserves observation only, never command authority.
  const reader = scope ?? history.terminalReader ?? null;
  const lifecycle = useMemo(() => hostedLifecycleClient(client, reader, identity, observeReplay), [client, reader, identity, observeReplay]);
  const live = useConversationTurnLifecycle(reader?.turnId, identity.enabled && reader !== null, lifecycle, reader);
  const activeProjection = identity.enabled && live.isReplayReady ? live.projection : null;
  const commitReview = useCommitReview(client, activeProjection?.turnId, activeProjection?.pendingApproval);
  const liveTurn = activeProjection && !activeProjection.terminal ? activeProjection.turnId : null;
  const admittedDraft = Boolean(liveTurn && activeProjection?.lastSequence && visibleDelivery?.pendingDraft);
  useEffect(() => {
    if (!history.historyReady || !liveTurn || !(admittedDraft || activeProjection?.inputSequence)) return;
    const controller = new AbortController();
    history.refreshMessages(controller.signal);
    return () => controller.abort();
  }, [identity, liveTurn, admittedDraft, activeProjection?.inputSequence, history.historyReady]);
  const selectedProjection = useRef(live.readCurrentProjection);
  selectedProjection.current = live.readCurrentProjection;
  const selectedContext = useRef(history.workspaceContext);
  selectedContext.current = history.workspaceContext;
  const projections = useMemo(() => mergeLifecycleProjections(history.projections, {}, activeProjection),
    [history.projections, activeProjection]);
  recoveryObserver.observeProjections(identity, history.projections, live.projection);
  const recovery = recoveryObserver.recovery;
  const readerStopped = useRef(false);
  readerStopped.current = Boolean(live.error || recovery);
  // The Stop follower can observe settlement before the selected reader projects it.
  const canRetryReader = (selected: ConversationScope) =>
    sameConversationScope(recoveryObserver.selectedScope, selected) && !selectedProjection.current()?.terminal;
  const resumeAfterStop = (selected: ConversationScope) => {
    if (readerStopped.current && canRetryReader(selected)) live.retry();
  };
  // Only the canonical history reader can confirm a durable source message.
  // Optimistic rows below may already carry reserved identity and are not receipts.
  const canonicalMessages: readonly Message[] = history.messages;
  const displayed = history.preview ?? history.messages;
  const messages = useMemo(() => {
    const draft = visibleDelivery?.optimisticDraft;
    if (!draft || displayed.some((message) => message.id === draft.id)) return displayed;
    const appendMessage = buildChatAppendMessage(draft.prompt, [...draft.imageAttachments ?? []]);
    const message: Message = { id: draft.id, role: appendMessage.role, content: appendMessage.content as Message["content"] };
    const reserved = visibleDelivery?.optimisticScope;
    const metadata = {
      ...(appendMessage.imageMetadata ? { imageAttachments: appendMessage.imageMetadata } : {}),
      ...(reserved ? { canonicalIdentity: {
        workspaceId: reserved.workspaceId, threadId: reserved.threadId, turnId: reserved.turnId, runAttemptId: reserved.runAttemptId,
      } } : {}),
    };
    return [...displayed, Object.keys(metadata).length > 0 ? Object.assign(message, { data: { metadata } }) : message];
  }, [displayed, visibleDelivery?.optimisticDraft, visibleDelivery?.optimisticScope]);
  const transcript = useMemo(
    () => messages === canonicalMessages && history.turns ? history.turns : buildConversationTurns(messages),
    [messages, canonicalMessages, history.turns],
  );
  const conversationTurns = useMemo(() => {
    if (history.replayError || live.error || history.historyError) return transcript;
    return previewSavedAnswers(transcript, history.projections, activeProjection?.turnId);
  }, [transcript, history.projections, activeProjection?.turnId, history.replayError, live.error, history.historyError]);
  const active = (captured: Owner | null): captured is Owner => Boolean(
    captured && owner.current === captured && !captured.controller.signal.aborted &&
    current.current === captured.identity && captured.identity.enabled,
  );
  const assertMutationAllowed = (capturedIdentity: HostedConversationIdentity, target?: ConversationScope | null): void => {
    recoveryObserver.assertMutationAllowed(capturedIdentity, target);
  };
  const updateDelivery = (captured: Owner, update: Partial<DeliveryState>) => {
    if (!active(captured)) return;
    setDelivery((previous) => ({
      identity, scope: null, acceptedScope: null, pendingDraft: null, optimisticDraft: null, optimisticScope: null, fingerprint: null, error: null, submitting: false, stopping: false,
      ...(previous?.identity === identity ? previous : {}), ...update,
    }));
  };

  useEffect(() => {
    const captured: Owner = { identity, controller: new AbortController() };
    owner.current = captured;
    command.current = null;
    stopCommand.current = null;
    approvalCommand.current = null;
    attempt.current = null;
    return () => {
      captured.controller.abort();
      // Detaching observation is never a runtime Stop or a prompt retry.
      if (owner.current === captured) owner.current = null;
    };
  }, [identity]);

  useEffect(() => {
    if (!deliveryAcknowledged || !visibleDelivery) return;
    setDelivery((previous) => previous === visibleDelivery
      ? { ...previous, scope: null, optimisticDraft: null, optimisticScope: null, pendingDraft: null,
          fingerprint: null, error: previous.error?.draftId === previous.optimisticDraft?.id ? null : previous.error } : previous);
  }, [deliveryAcknowledged, visibleDelivery]);

  useEffect(() => {
    if (!activeProjection?.terminal) return;
    settledTurnCache(identity.client, identity.key).remember(activeProjection);
    if (observedTerminal.current?.identity === identity && observedTerminal.current.eventId === activeProjection.terminal.eventId) return;
    observedTerminal.current = { identity, eventId: activeProjection.terminal.eventId };
    // The transcript was read after this turn had already finished. A live
    // completion or a different attempt still needs a fresh saved transcript.
    if (!visibleDelivery && history.historyReady && history.scope &&
        identity.terminalTurnIdAtOpen === activeProjection.turnId &&
        history.scope.turnId === activeProjection.turnId &&
        activeProjection.runtimeAttempt?.threadId === history.scope.threadId &&
        activeProjection.runtimeAttempt.runAttemptId === history.scope.runAttemptId) return;
    const captured = owner.current;
    // Settlement ends the local reservation bridge. Keep the optimistic identity
    // for message acknowledgement, but let fresh history select the next attempt.
    if (active(captured)) updateDelivery(captured, { stopping: false, scope: null });
    stopCommand.current = null;
    history.reload(reader ?? undefined);
  }, [identity, activeProjection?.terminal?.eventId]);

  useEffect(() => { approvalCommand.current = null; }, [identity, activeProjection?.pendingApproval?.approvalId]);

  const missingRunningScope = !scope && ["running", "waiting_for_approval", "paused"].includes(session.status);
  const pendingDraft = visibleDelivery?.pendingDraft ?? null;
  const isSubmitting = visibleDelivery?.submitting === true;
  const isStopping = visibleDelivery?.stopping === true;
  // Strict submit receipts and successful saved scope reads prove admission
  // before sequence 1. A reserved-only scope read returns recovery-required,
  // so neither the delivery reservation nor optimistic history is proof.
  const hasAcceptedScope = Boolean(scope && [
    visibleDelivery?.acceptedScope,
    history.historyReady && !history.scopeRecoveryError ? history.scope : null,
  ].some((acceptedScope) => acceptedScope &&
    scope.sessionId === acceptedScope.sessionId && scope.runId === acceptedScope.runId &&
    scope.workspaceId === acceptedScope.workspaceId && scope.threadId === acceptedScope.threadId &&
    scope.turnId === acceptedScope.turnId && scope.runAttemptId === acceptedScope.runAttemptId));
  const canSubmit = identity.enabled && history.historyReady && !history.loading &&
    history.workspaceContext?.workspaceStatus !== "archived" && !missingRunningScope &&
    !history.scopeRecoveryError &&
    !recovery && !pendingDraft && !isSubmitting && !isStopping && (!scope || Boolean(activeProjection?.terminal));
  // An accepted scope also exists for completed turns while reopening a chat.
  // Until replay arrives, only a live submission or recovery can override a saved terminal.
  const restoringTerminal = Boolean(scope && !activeProjection && !recovery && !isSubmitting &&
    !pendingDraft && scope.turnId === session.lastTerminalTurnId);
  const canStop = !restoringTerminal && recoveryObserver.canInterrupt(identity, scope) && !isStopping && (isSubmitting || Boolean(scope &&
    !activeProjection?.terminal && (recovery || hasAcceptedScope || (activeProjection && activeProjection.lastSequence > 0) || pendingDraft)));

  async function submit(draft: HostedNativeDraft): Promise<SubmissionOutcome> {
    const captured = owner.current;
    const context = history.workspaceContext;
    if (!active(captured) || current.current !== identity || !history.isReadable() || !context ||
      history.loading || selectedContext.current !== context || recoveryObserver.selectedScope !== scope ||
      isStopping || context.workspaceStatus === "archived" || command.current) {
      return { status: "inactive" };
    }
    assertMutationAllowed(identity, recoveryObserver.selectedScope);
    // Capture caller-owned data before any await. A retry cannot replace this snapshot.
    const recordTurn = beginReplyTiming("desktop-hosted", draft.id);
    const frozenDraft = captureHostedNativeDraft(draft);
    const fingerprint = JSON.stringify([identity.submissionKey, frozenDraft]);
    if (pendingDraft && (visibleDelivery?.fingerprint !== fingerprint || pendingDraft.id !== draft.id)) {
      throw new Error("Delivery is unconfirmed. Retry the unchanged prompt or read its saved status first.");
    }
    const remembered = findSubmissionAttempt(identity.sessionId, draft.id);
    const retrying = pendingDraft !== null || Boolean(remembered?.wireBody &&
      remembered.intentFingerprint === fingerprint && remembered.originalRunId === identity.runId);
    if (!retrying) assertHostedFirstTurnRepository(frozenDraft, context);
    if (history.scopeRecoveryError && !retrying) return { status: "inactive" };
    if (missingRunningScope && !retrying) return { status: "inactive" };
    if (!retrying && scope && !activeProjection?.terminal) return { status: "inactive" };
    const intentKey = `explicit:${identity.submissionKey}:${draft.id}`;
    const submissionSignal = captured.controller.signal;
    const isInvocationActive = () => active(captured) || Boolean(
      submissionSignal.aborted && owner.current === null && current.current === identity &&
      options.canFinishSubmission?.(identity.sessionId, frozenDraft.id),
    );
    const stopExact = async (selected: ConversationScope) => {
      assertMutationAllowed(identity, selected);
      if (active(captured) && stopCommand.current) return stopCommand.current;
      await interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, selected, identity, observeReplay), interruptTurn: (request) => {
        assertMutationAllowed(identity, selected);
        return client.interruptTurn(request);
      } },
        selected, () => undefined);
    };
    let receiptAttempt: SubmissionAttempt | null = null;
    const operation = submitConversationMessage({
      sessionId: identity.sessionId, runId: identity.runId, runScopeGeneration: binding.generation,
      clientMessageId: draft.id, intentKey, intentFingerprint: fingerprint,
      lifecycleClient: hostedLifecycleClient(client, undefined, identity, observeReplay),
      readAdmission: async (sessionId, runId, signal) => {
        const saved = await client.getTurnScope({ sessionId, runId: RunIdSchema.parse(runId) }, signal);
        return saved && hostedConversationScope(identity, saved, context);
      },
      resolveProviderConfig: async () => frozenDraft.configuration,
      isInvocationActive,
      onInactiveScopeAfterProviderResolution: () => undefined,
      isStopPending: () => attempt.current?.owner === captured && attempt.current.attempt.stopRequested,
      onAttemptAcquired: (acquired) => {
        receiptAttempt = acquired;
        receipt.slot.remember(acquired, acquired.scope);
        attempt.current = { owner: captured, attempt: acquired };
        updateDelivery(captured, { acceptedScope: null, pendingDraft: frozenDraft, optimisticDraft: frozenDraft, optimisticScope: null, fingerprint, submitting: true, error: null });
      },
      reserveScope: async (acquired) => {
        assertMutationAllowed(identity, recoveryObserver.selectedScope);
        const reserved = await client.reserveTurnScope({
          sessionId: identity.sessionId, runId: RunIdSchema.parse(acquired.originalRunId),
          clientMessageId: acquired.clientMessageId,
        });
        const reservedScope = hostedConversationScope(identity, reserved, context);
        assertMutationAllowed(identity, reservedScope);
        return reservedScope;
      },
      onReserved: (reserved) => {
        if (!isInvocationActive()) return false;
        assertMutationAllowed(identity, reserved);
        hostedConversationScope(identity, reserved, context);
        recordTurn(reserved.turnId);
        recoveryObserver.selectReservedScope(reserved);
        updateDelivery(captured, { scope: reserved, optimisticScope: reserved });
        return true;
      },
      dispatch: async ({ scope: reserved, attempt: acquired }) => {
        assertMutationAllowed(identity, reserved);
        // Confirm the same repository, then let the SDK replay the exact original envelope.
        if (acquired.wireBody) assertHostedFirstTurnRepositoryIdentity(frozenDraft, context);
        const request = ChatRequestBodySchema.parse(acquired.wireBody
          ? JSON.parse(acquired.wireBody).params : hostedNativeRequest(frozenDraft, reserved, context));
        receipt.slot.remember(acquired, reserved);
        await dispatchHostedConversationSubmission({
          client: hostedSubmissionClient(client, () => {
            if (!isInvocationActive()) throw new Error("The original hosted task is no longer available.");
            assertMutationAllowed(identity, reserved);
            if (!sameConversationScope(recoveryObserver.selectedScope, reserved))
              throw new Error("The hosted task changed before command dispatch.");
          }), attempt: acquired, request,
          onAcknowledgement: () => {
            if (active(captured) && canRetryReader(reserved)) live.retry();
          },
        });
      },
      interruptAcceptedTurn: async (_acquired, reserved) => {
        try { await stopExact(reserved); }
        catch (error) {
          updateDelivery(captured, { error: { message: error instanceof Error ? error.message : "Stop settlement is unconfirmed." }, stopping: false });
          throw error;
        }
      },
      interruptUnconfirmedTurn: async (_acquired, reserved) => {
        try { await stopExact(reserved); return true; } catch { return false; }
      },
      onReservationCancelled: () => updateDelivery(captured, { scope: null }),
    }).then((outcome) => {
      receipt.slot.settle(receiptAttempt, outcome);
      if (!active(captured)) return outcome;
      const confirmed = outcome.status === "accepted" || (outcome.status === "cancelled" && outcome.admission !== "unconfirmed");
      updateDelivery(captured, {
        submitting: false, stopping: false,
        ...(outcome.status === "accepted" || (outcome.status === "cancelled" && outcome.admission === "accepted")
          ? { acceptedScope: outcome.scope ?? null } : {}),
        ...(confirmed ? { pendingDraft: null, fingerprint: null, error: null, stopping: false } : {}),
        ...(outcome.status === "cancelled" && outcome.admission === "not-dispatched" ? { optimisticDraft: null } : {}),
        ...(outcome.status === "cancelled" && outcome.stopUnconfirmed
          ? { error: { message: "Message accepted. Stop is unconfirmed. Check saved status or try Stop again." } } : {}),
        ...(outcome.status === "unconfirmed" ? { error: { message: outcome.message, draftId: frozenDraft.id } } : {}),
      });
      if (outcome.status === "cancelled" && outcome.admission === "accepted" && !outcome.stopUnconfirmed && outcome.scope) {
        resumeAfterStop(outcome.scope);
        return outcome;
      }
      // A late submission response must not replace a reader draining receipts.
      if (outcome.scope && !canRetryReader(outcome.scope)) return outcome;
      if (confirmed || outcome.scope) history.reload();
      if (outcome.scope) live.retry();
      return outcome;
    }).finally(() => { if (active(captured)) command.current = null; });
    command.current = operation;
    return operation;
  }

  async function stop(): Promise<void> {
    const captured = owner.current;
    const selected = recoveryObserver.selectedScope;
    if (!active(captured) || current.current !== identity || selected !== scope) return;
    if (!recoveryObserver.canInterrupt(identity, selected)) throw new Error("The selected task changed before Stop.");
    const pending = attempt.current?.owner === captured && attempt.current.attempt.active ? attempt.current.attempt : null;
    if (pending) {
      // Let the submission owner reconcile any lost receipt and interrupt
      // exactly that attempt. Never send a second interrupt in parallel.
      pending.stopRequested = true;
      pending.transportAbortController?.abort();
      updateDelivery(captured, { stopping: true });
      return;
    }
    if (activeProjection?.terminal) return;
    if (!selected) {
      if (attempt.current?.owner === captured) updateDelivery(captured, { stopping: true });
      return;
    }
    if (stopCommand.current) return stopCommand.current;
    updateDelivery(captured, { stopping: true, error: null });
    const operation = interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, selected, identity, observeReplay), interruptTurn: (request) => {
        if (!recoveryObserver.canInterrupt(identity, selected)) throw new Error("The selected task changed before Stop.");
        return client.interruptTurn(request);
      } },
      selected, () => undefined).then(() => {
      if (!active(captured) || recoveryObserver.selectedScope !== selected) return;
      updateDelivery(captured, { stopping: false });
      resumeAfterStop(selected);
    }).catch((error: unknown) => {
      updateDelivery(captured, { stopping: false, error: { message: error instanceof Error ? error.message : "Stop settlement is unconfirmed." } });
      throw error;
    }).finally(() => { if (active(captured)) stopCommand.current = null; });
    stopCommand.current = operation;
    return operation;
  }

  async function decideApproval(decision: ApprovalDecision): Promise<void> {
    assertMutationAllowed(identity, recoveryObserver.selectedScope);
    const captured = owner.current;
    const selected = scope;
    const approval = activeProjection?.pendingApproval;
    if (!active(captured) || current.current !== identity || recoveryObserver.selectedScope !== selected || !selected ||
      !approval || activeProjection?.terminal || approval.approvalId !== decision.approvalId) {
      throw new Error("Read the current hosted approval before deciding it.");
    }
    const projected = selectedProjection.current();
    if (projected?.terminal || projected?.pendingApproval?.approvalId !== decision.approvalId) {
      throw new Error("The hosted approval changed before this decision.");
    }
    const chosen = Object.freeze({ ...decision });
    if (chosen.decision !== "approved" && chosen.grantScope !== undefined) {
      throw new Error("Only an approval can grant future access.");
    }
    const option = chosen.decision === "approved"
      ? chosen.grantScope && chosen.grantScope !== "once" ? `allow_${chosen.grantScope}` : "allow_once"
      : chosen.decision === "denied" ? "deny" : "cancel";
    if (!approval.options.some((candidate) => candidate.id === option ||
      (option === "allow_once" && candidate.id === "approve") || (option === "cancel" && candidate.id === "abort"))) {
      throw new Error("This decision is not offered by the current runtime request.");
    }
    const pending = approvalCommand.current;
    if (pending) {
      if (pending.decision.approvalId === chosen.approvalId && pending.decision.decision === chosen.decision &&
        pending.decision.grantScope === chosen.grantScope) return pending.operation;
      throw new Error("A different decision for this approval is still pending.");
    }
    let capturedCommand: ApprovalCommand;
    let reason = null;
    if (chosen.decision === "approved" && approval.metadata?.toolName === "git_commit") {
      const review = CommitReviewSchema.parse(approval.metadata.commitReview);
      if (review.approvalId !== chosen.approvalId || review.expiresAt <= Date.now() || !commitReview?.acknowledgment ||
          review.nonce !== CommitReviewSchema.parse(projected.pendingApproval.metadata?.commitReview).nonce)
        throw new Error("Commit review changed or expired.");
      reason = commitReview.acknowledgment;
    }
    assertMutationAllowed(identity, selected);
    const operation = client.submitLifecycleApproval({
      ...chosen, turnId: TurnIdSchema.parse(selected.turnId),
      decidedBy: userIdFromExternalId(identity.accountId), reason,
    }).then((receipt) => {
      if (!active(captured)) return;
      if (receipt.type !== "approval.decided" || receipt.turnId !== selected.turnId ||
        receipt.threadId !== selected.threadId || receipt.runAttemptId !== selected.runAttemptId ||
        receipt.approvalId !== chosen.approvalId || receipt.payload.status !== chosen.decision ||
        (approval.metadata?.toolName === "git_commit" && receipt.payload.reason !== reason) ||
        receipt.itemId !== approval.itemId || receipt.payload.grantScope !== (chosen.grantScope === "once" ? undefined : chosen.grantScope)) {
        throw new Error("Approval receipt belongs to another hosted request.");
      }
    }).catch((error: unknown) => {
      if (active(captured) && approvalCommand.current === capturedCommand) approvalCommand.current = null;
      throw error;
    }).finally(() => {
      if (active(captured) && canRetryReader(selected)) live.retry();
    });
    capturedCommand = { decision: chosen, operation };
    approvalCommand.current = capturedCommand;
    return operation;
  }

  async function readTurnDiff(turnId: string): Promise<GetTurnDiffResponse> {
    const captured = owner.current;
    const projection = projections[turnId];
    if (!active(captured) || current.current !== identity || !history.isReadable() || !projection?.terminal ||
      (turnId !== scope?.turnId && !conversationTurns.some((turn) => turn.turnId === turnId))) {
      throw new Error("Read this task's canonical terminal turn before opening its saved diff.");
    }
    const result = await client.getTurnDiff({ turnId: TurnIdSchema.parse(turnId) });
    if (!active(captured)) throw new Error("The hosted task changed while its saved diff was loading.");
    if (result.diff && result.diff.turnId !== turnId) throw new Error("Saved diff belongs to another hosted turn.");
    return result;
  }

  return {
    messages, canonicalMessages, conversationTurns, projections, activeProjection, scope, commitReview,
    hostedReceipt: live.hostedReceipt,
    workspaceContext: history.workspaceContext,
    historyReady: history.historyReady, loading: history.loading,
    historyError: history.historyError ?? (missingRunningScope && history.historyReady ? "The saved running task has no recoverable canonical turn scope." : null),
    scopeRecoveryError: history.scopeRecoveryError,
    historicalReplayError: history.replayError,
    deliveryError: visibleDelivery?.error?.message ?? (!visibleDelivery && history.historyReady ? receipt.notice : null),
    deliveryErrorDraftId: visibleDelivery ? visibleDelivery.error?.draftId ?? null : history.historyReady ? receipt.noticeDraftId : null,
    continuationError: identity.enabled ? recovery
      ? "This task needs recovery review. Work was not restarted." : live.error : null,
    continuationStatus: identity.enabled && !recovery ? live.continuationStatus : null,
    recoveryRequired: recovery !== null,
    recovery,
    isSubmitting, isStopping, canSubmit, canStop, pendingDraft, restoringTerminal,
    submit, stop, decideApproval, readTurnDiff,
    isMutationAllowed: () => recoveryObserver.isMutationAllowed(identity),
    reload: () => { if (current.current === identity) { history.reload(); live.retry(); } },
  };
}
