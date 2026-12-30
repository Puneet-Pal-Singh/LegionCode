import { useHostedLead } from "./useHostedLead";
import type { Message } from "@ai-sdk/react";
import {
  ChatRequestBodySchema as WireBody,
  TurnIdSchema,
  approvedNativeHandoff,
  dispatchHostedConversationSubmission,
  submitConversationMessage,
  watchPendingSubmission,
  hasSubmissionReceipt,
  retireSubmissionIntent,
  interruptAndAwaitTerminal,
  sameConversationScope,
  type SubmissionAttempt,
  type HarnessSelectionResponse,
  type SubmissionOutcome,
  type PlatformHttpTransportOptions,
} from "@legioncode/sdk";
import type { HostedSessionWorkspaceContext } from "@legioncode/sdk";
import {
  DEFAULT_RUN_MODE,
  RunModeSchema,
  type ProductMode,
  type RunMode,
} from "@repo/shared-types";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { logClientEvent, logClientWarning } from "../lib/client-logger.js";
import { dispatchRunSummaryRefresh } from "../lib/run-summary-events.js";
import { useProviderStore } from "./useProviderStore.js";
import { useAuth } from "../contexts/AuthContext";
import { SessionSubmissionContext } from "./chat/SessionSubmissionContext";
import type { ChatDebugEvent } from "../types/chat-debug.js";
import {
  normalizeChatErrorMessage,
} from "../lib/chat-errors";
import {
  requireResolvedProviderConfig,
  type ResolvedProviderConfig,
} from "../lib/chat-provider-config";
import {
  ChatRequestBodySchema,
  parseChatRequestBody,
  resolveRuntimeHarnessId,
  type ChatRequestBody,
} from "../lib/chat-request";
import { resolveReasoningEffortForRequest } from "../lib/model-reasoning-preferences";
import { loadSessionBranchPreference } from "../lib/session-branch-preference";
import {
  beginReplyTiming,
  useHostedSubmissionReceipt,
  buildChatAppendMessage,
  toRedactedImageMetadata,
  type ChatImageAttachment,
  type ReviewedBuilder,
  type ChatUserContent,
  type ChatAppendMessage,
} from "@legioncode/client-ui";
import { createRunId } from "../lib/run-id";
import {
  bootstrapConversationScope,
  conversationScopeKey,
  isEstablishedRunScope,
  isTurnScopeRecoveryError,
  publishConversationScopeReady,
  resumeConversationScope,
} from "./conversationScope";
import { ConversationScopeHttpError, type ConversationScope } from "@legioncode/sdk";
import { createWebPlatformClient } from "../services/api/platformClient";
import { useConversationInputCommands } from "./chat/useConversationInputCommands";
import {
  CONVERSATION_RECOVERY_REASON,
  guardHostedConversationSubmission,
  useConversationMutationAvailability,
} from "./chat/useConversationMutationAvailability";
import {
  useActiveTurnProjection,
  deriveCanonicalRunLoading,
  resolveActiveProjectionTurnId,
  type ActiveTurnProjection,
} from "./useActiveTurnProjection.js";

export { buildChatAppendMessage, type ChatUserContent, type ChatAppendMessage } from "@legioncode/client-ui";


type TurnConfig = {
  provider?: ResolvedProviderConfig;
  harnessSelection?: ChatRequestBody["harnessSelection"];
  handoff?: ReturnType<typeof approvedNativeHandoff>;
  retry?: ChatRequestBody;
};

interface ChatSubmitAttachments {
  imageAttachments?: ChatImageAttachment[];
}

interface UseChatCoreResult {
  prepareHostedMutation: NonNullable<PlatformHttpTransportOptions["prepareRequest"]>;
  optimisticUserMessageId: string | null;
  input: string;
  handleInputChange: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  handleSubmit: (
    e?: FormEvent,
    attachments?: ChatSubmitAttachments,
    builder?: ReviewedBuilder,
  ) => Promise<boolean>;
  submitFollowUp: (
    text: string,
    attachments: ChatSubmitAttachments | undefined,
    delivery: "queue" | "steer",
  ) => Promise<boolean>;
  append: (message: ChatAppendMessage, revisionTarget?: string, expectedLead?: HarnessSelectionResponse | null, handoff?: { admissionId?: string }) => Promise<SubmissionOutcome>;
  optimisticUserMessage: Message | null;
  isLoading: boolean;
  stop: () => void;
  runId: string;
  scope: ConversationScope | null;
  serverTurnId: string | null;
  activeTurnProjection: ActiveTurnProjection;
  resetRun: () => void;
  isModelConfigReady: boolean;
  resumeInterruptedTurn: (expectedTerminalSequence: number) => Promise<boolean>;
  applyStartedQueueReceipt: (
    receipt: Extract<
      import("@legioncode/sdk").ThreadInputReceipt,
      { status: "started" }
    >,
    expectedScope: ConversationScope,
  ) => boolean;
  error: string | null;
  scopeRecoveryError: ConversationScopeHttpError | null;
  retryScopeRead: () => Promise<void>;
  pendingReceiptId: string | null;
  clearNonCanonicalError: () => void;
  debugEvents: ChatDebugEvent[];
  reviseTurn: (turnId: string, content: string) => Promise<boolean>;
}

const STOPPED_UNCONFIRMED = "The stopped chat request may have been admitted. Retry only after checking the saved conversation.";

/** Own the visible draft and bind submissions to the saved session and run. */
export function useChatCore(
  sessionId: string,
  externalRunId?: string,
  mode: RunMode = DEFAULT_RUN_MODE,
  productMode?: ProductMode,
  onServerProjectionAvailable?: () => void,
  onRunIdChange?: (runId: string) => void,
  workspaceContext?: HostedSessionWorkspaceContext | null,
  turnSignal?: string,
  verifiedMessages: readonly Message[] = [],
): UseChatCoreResult {
  const { user } = useAuth();
  const { slot: receiptSlot, notice: receiptNotice } = useHostedSubmissionReceipt(
    user ? String(user.id) : null, sessionId, verifiedMessages,
  );
  const isWorkspaceExecutionAllowed = Boolean(
    workspaceContext?.sessionId === sessionId &&
    workspaceContext.workspaceStatus !== "archived",
  );
  const [internalRunId, setInternalRunId] = useState<string>(() =>
    createRunId(),
  );
  const [error, setError] = useState<string | null>(null);
  const [scopeRecoveryError, setScopeRecoveryError] =
    useState<ConversationScopeHttpError | null>(null);
  const scopeRecoveryErrorRef = useRef(scopeRecoveryError);
  scopeRecoveryErrorRef.current = scopeRecoveryError;
  const errorRef = useRef(error);
  errorRef.current = error;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [serverTurnId, setServerTurnId] = useState<string | null>(null);
  const [pendingUserMessage, setPendingUserMessage] = useState<{
    scopeKey: string;
    message: Message;
  } | null>(null);
  const [optimisticUserMessageId, setOptimisticUserMessageId] = useState<
    string | null
  >(null);
  const [debugEvents, setDebugEvents] = useState<ChatDebugEvent[]>([]);
  const preAdmissionStopKeyRef = useRef<string | null>(null);
  const stopRequestedRef = useRef(false);
  const activeSubmissionAttemptRef = useRef<SubmissionAttempt | null>(null);
  const retainedSubmissionScopeRef = useRef<ConversationScope | null>(null);
  const mountGenerationRef = useRef(0);
  const canFinishSubmission = useContext(SessionSubmissionContext);
  const canDetach = useRef<(() => boolean) | null>(null);
  useEffect(() => () => {
    mountGenerationRef.current += 1;
    if (!canDetach.current?.()) activeSubmissionAttemptRef.current?.transportAbortController?.abort();
  }, []);
  const activeComposerSubmissionRef = useRef<string | null>(null);
  const latestComposerInputRef = useRef("");
  const composerInputVersionRef = useRef(0);
  const clearedDraftVersionRef = useRef<number | null>(null);
  const restoredDraftVersionRef = useRef<number | null>(null);
  const [uncertainDelivery, setUncertainDelivery] = useState<{
    scope: ConversationScope; id: string; message: string;
  } | null>(null);
  const runId = externalRunId || internalRunId;
  const [conversationScope, setConversationScope] =
    useState<ConversationScope | null>(null);
  const clearNonCanonicalError = useCallback(() => setError(null), []);
  const activeConversationScope =
    conversationScope?.sessionId === sessionId &&
    (conversationScope.runId === runId ||
      activeSubmissionAttemptRef.current?.scope?.turnId ===
        conversationScope.turnId ||
      retainedSubmissionScopeRef.current?.turnId === conversationScope.turnId)
      ? conversationScope
      : null;
  const scopeKey = activeConversationScope
    ? conversationScopeKey(activeConversationScope)
    : null;
  const runScopeKey = `${encodeURIComponent(sessionId)}:${encodeURIComponent(runId)}`;
  const lastRenderedRunScopeKeyRef = useRef(runScopeKey);
  const runScopeGenerationRef = useRef(0);
  if (lastRenderedRunScopeKeyRef.current !== runScopeKey) {
    lastRenderedRunScopeKeyRef.current = runScopeKey;
    runScopeGenerationRef.current += 1;
  }
  const renderedScopeGeneration = runScopeGenerationRef.current;
  const activeScopeKeyRef = useRef(scopeKey);
  const activeRunScopeKeyRef = useRef(runScopeKey);
  const activeConversationScopeRef = useRef(activeConversationScope);
  const isActiveScope = useCallback(
    (candidateScopeKey: string | null) =>
      activeScopeKeyRef.current === candidateScopeKey,
    [],
  );
  const isActiveRunScope = useCallback(
    (candidateRunScopeKey: string) =>
      activeRunScopeKeyRef.current === candidateRunScopeKey,
    [],
  );
  const isActiveRunInvocation = useCallback(
    (candidateRunScopeKey: string, candidateGeneration: number) =>
      runScopeGenerationRef.current === candidateGeneration &&
      activeRunScopeKeyRef.current === candidateRunScopeKey,
    [],
  );

  useEffect(() => {
    activeScopeKeyRef.current = scopeKey;
    activeConversationScopeRef.current = activeConversationScope;
    setServerTurnId(activeConversationScope?.turnId ?? null);
    const presentationScopeKey = scopeKey ?? runScopeKey;
    setPendingUserMessage((current) =>
      current?.scopeKey === presentationScopeKey ? current : null,
    );
  }, [activeConversationScope, runScopeKey, scopeKey]);

  useEffect(() => {
    activeRunScopeKeyRef.current = runScopeKey;
    preAdmissionStopKeyRef.current = null;
    stopRequestedRef.current = false;
    setError(null);
    setScopeRecoveryError(null);
    setIsSubmitting(false);
    setIsStopping(false);
    setOptimisticUserMessageId(null);
    setDebugEvents([]);
  }, [runScopeKey]);

  const refreshConversationScope = useCallback(
    async (manual: boolean, signal?: AbortSignal): Promise<void> => {
      const normalizedSessionId = sessionId.trim();
      const normalizedRunId = runId.trim();
      const requestedRunScopeKey = `${encodeURIComponent(normalizedSessionId)}:${encodeURIComponent(normalizedRunId)}`;
      if (!normalizedSessionId || !normalizedRunId) return;
      const originatingError = errorRef.current;
      const originatingScopeError = scopeRecoveryErrorRef.current;
      const requestGeneration = runScopeGenerationRef.current;
      const requestScopeKey = activeScopeKeyRef.current;
      const requestSubmissionToken =
        activeSubmissionAttemptRef.current?.token ?? null;
      const ownsScopeRead = () =>
        !signal?.aborted &&
        isActiveRunScope(requestedRunScopeKey) &&
        runScopeGenerationRef.current === requestGeneration &&
        activeScopeKeyRef.current === requestScopeKey &&
        (activeSubmissionAttemptRef.current?.token ?? null) ===
          requestSubmissionToken;
      try {
        const scope = await resumeConversationScope(
          normalizedSessionId,
          normalizedRunId,
          signal,
        );
        if (!ownsScopeRead()) return;
        if (!scope) {
          if (!manual) return;
          const missingScope = new ConversationScopeHttpError({
            status: 404,
            code: "TURN_SCOPE_NOT_FOUND",
            message: "No saved turn was found for this conversation.",
            retryable: false,
          });
          setScopeRecoveryError((current) =>
            current === originatingScopeError || current === null
              ? missingScope
              : current,
          );
          setError((current) =>
            current === originatingError || current === null
              ? missingScope.message
              : current,
          );
          return;
        }
        if (!manual && !originatingScopeError && sameConversationScope(activeConversationScopeRef.current, scope)) return;
        activeScopeKeyRef.current = conversationScopeKey(scope);
        activeConversationScopeRef.current = scope;
        setConversationScope(scope);
        setError((current) => (current === originatingError ? null : current));
        setScopeRecoveryError((current) =>
          current === originatingScopeError ? null : current,
        );
        publishConversationScopeReady(scope);
      } catch (error: unknown) {
        if (!ownsScopeRead()) return;
        if (
          !manual &&
          isEstablishedRunScope(
            activeConversationScopeRef.current,
            normalizedSessionId,
            normalizedRunId,
          )
        ) {
          return;
        }
        const scopeError =
          error instanceof ConversationScopeHttpError
            ? error
            : new ConversationScopeHttpError({
                status: 0,
                code: "TURN_SCOPE_READ_FAILED",
                message: "Could not read the saved conversation status.",
                retryable: true,
              });
        setScopeRecoveryError((current) =>
          current === originatingScopeError || current === null
            ? scopeError
            : current,
        );
        setError((current) =>
          current === originatingError || current === null
            ? scopeError.message
            : current,
        );
        logClientWarning("chat/scope", "reconstruction-failed", {
          runId: normalizedRunId,
          sessionId: normalizedSessionId,
          code: scopeError.code,
          status: scopeError.status,
          retryable: scopeError.retryable,
        });
      }
    },
    [isActiveRunScope, runId, sessionId],
  );

  useEffect(() => {
    if (!sessionId.trim() || !externalRunId?.trim()) {
      setConversationScope(null);
      return;
    }
    const controller = new AbortController();
    // Other clients can admit another turn under this same run ID. Session
    // activity invalidates the read, but only the server can select the turn.
    // Wait for any in-flight local submission to finish before reconciling.
    const resume = () => {
      if (!controller.signal.aborted) void refreshConversationScope(false, controller.signal);
    };
    const onReconnect = () => {
      if (!activeSubmissionAttemptRef.current?.active) resume();
    };
    window.addEventListener("online", onReconnect);
    const unsubscribe = watchPendingSubmission(sessionId, resume);
    if (!unsubscribe) resume();
    return () => {
      controller.abort();
      window.removeEventListener("online", onReconnect);
      unsubscribe?.();
    };
  }, [externalRunId, refreshConversationScope, runScopeKey, sessionId, turnSignal]);

  const retryScopeRead = useCallback(
    () => refreshConversationScope(true),
    [refreshConversationScope],
  );

  const pushDebugEvent = useCallback(
    (event: Omit<ChatDebugEvent, "id" | "timestamp">) => {
      setDebugEvents((previous) =>
        [
          {
            id: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            ...event,
          },
          ...previous,
        ].slice(0, 50),
      );
    },
    [],
  );

  const {
    status,
    credentials,
    selectedProviderId,
    selectedCredentialId,
    selectedModelId,
    providerModels,
    manageProviderModels,
    prepareForChat,
    resolveForChat,
  } = useProviderStore(runId, sessionId);
  const selectedModel =
    selectedProviderId && selectedModelId
      ? (providerModels[selectedProviderId]?.find(
          (model) => model.id === selectedModelId,
        ) ??
        manageProviderModels[selectedProviderId]?.find(
          (model) => model.id === selectedModelId,
        ))
      : undefined;
  const selectedModelEfforts = selectedModel?.capabilities?.reasoningEfforts;
  const hasConnectedCredential = credentials.length > 0;
  const lead = useHostedLead(sessionId);
  const delegated = Boolean(lead.receipt?.selection);
  const isModelConfigReady = !lead.blocked && (delegated || (status === "ready" && hasConnectedCredential));
  const [input, setInput] = useState("");
  const abortSubmissionTransport = useCallback(() => {
    activeSubmissionAttemptRef.current?.transportAbortController?.abort();
  }, []);

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      composerInputVersionRef.current += 1;
      latestComposerInputRef.current = event.target.value;
      setInput(event.target.value);
    },
    [],
  );

  const activeTurnProjection = useActiveTurnProjection({
    turnId: resolveActiveProjectionTurnId({
      activeTurnId: activeConversationScope?.turnId,
      // Never project a turn retained from the previous session/run. The
      // conversation scope is the identity gate for lifecycle rendering.
      serverTurnId: activeConversationScope ? serverTurnId : null,
      isSubmitting,
    }),
    transportLoading: isSubmitting,
    locallyReserved: sameConversationScope(activeConversationScope, retainedSubmissionScopeRef.current),
  });
  const { isMutationAllowed, isInterruptAllowed, requiresRecoveryReview, prepareMutationRequest } = useConversationMutationAvailability(sessionId, runId, activeConversationScope, activeTurnProjection);
  const prepareHostedMutation = useCallback<NonNullable<PlatformHttpTransportOptions["prepareRequest"]>>(
    (envelope) => prepareMutationRequest(envelope, () => activeConversationScopeRef.current), [prepareMutationRequest]);
  const lifecycleClient = useMemo(() => createWebPlatformClient({ prepareRequest: prepareHostedMutation }), [prepareHostedMutation]);
  const isAwaitingTurnAdmission =
    isSubmitting && pendingUserMessage?.scopeKey === runScopeKey;
  const canonicalRunLoading =
    isAwaitingTurnAdmission ||
    deriveCanonicalRunLoading(
      activeTurnProjection,
      isSubmitting || isStopping,
    );

  // Resolve the selected model once while drafting. Send joins the
  // same selection's request or retries a failed lookup through the store.
  const hasDraft = !delegated && input.length > 0 && !canonicalRunLoading &&
    isWorkspaceExecutionAllowed && isModelConfigReady &&
    Boolean(selectedProviderId && selectedModelId);
  useEffect(() => {
    if (!hasDraft || !prepareForChat) return;
    void prepareForChat().catch(() => {
      logClientWarning("chat/prepare", "provider-resolution-unavailable", {});
    });
  }, [hasDraft, prepareForChat, selectedProviderId, selectedModelId, selectedCredentialId]);

  const projectionRefreshTurnRef = useRef<string | null>(null);
  // Terminal status already refreshes the session. Reopening a settled chat
  // must not also request the entire sidebar for the old start event.
  const startedProjectionTurnId = !activeTurnProjection.isTerminal && activeTurnProjection.projection?.startedAt
    ? activeTurnProjection.turnId
    : null;
  useEffect(() => {
    if (
      !startedProjectionTurnId ||
      !isActiveRunScope(runScopeKey) ||
      projectionRefreshTurnRef.current === startedProjectionTurnId
    )
      return;
    projectionRefreshTurnRef.current = startedProjectionTurnId;
    // The title job starts before the workflow. Read its canonical projection
    // now rather than waiting for a potentially long-running chat response.
    onServerProjectionAvailable?.();
  }, [
    startedProjectionTurnId,
    isActiveRunScope,
    runScopeKey,
    onServerProjectionAvailable,
  ]);

  useEffect(() => {
    if (!activeTurnProjection.isTerminal) {
      return;
    }
    // Canonical terminal settlement owns loading. Keep the App Server request
    // alive so its actual ACK or transport failure is still classified; terminal
    // replay hydration reconciles the canonical transcript.
    setIsSubmitting(false);
    setIsStopping(false);
  }, [activeTurnProjection.isTerminal, activeTurnProjection.turnId]);
  const presentationScopeKey = scopeKey ?? runScopeKey;
  const optimisticUserMessage =
    pendingUserMessage?.scopeKey === presentationScopeKey
      ? pendingUserMessage.message
      : null;

  const resetRun = useCallback(() => {
    if (!externalRunId) {
      setInternalRunId(createRunId());
    }
  }, [externalRunId]);

  const resolveProviderConfigFromApi = useCallback(
    async (requestScopeKey: string): Promise<ResolvedProviderConfig | null> => {
      const resolvedConfig = await resolveForChat();
      if (!isActiveRunScope(requestScopeKey)) {
        return null;
      }

      return requireResolvedProviderConfig({
        providerId: resolvedConfig.providerId,
        modelId: resolvedConfig.modelId,
        credentialId: resolvedConfig.credentialId,
        contextWindow: resolvedConfig.contextWindow,
        pricing: resolvedConfig.pricing,
        source: "provider_resolve_api",
      });
    },
    [isActiveRunScope, resolveForChat],
  );

  const buildChatRequestBody = useCallback(
    (
      { provider: config, harnessSelection, handoff }: TurnConfig,
      clientMessageId: string,
      identity: ConversationScope,
      repositoryFields: Pick<ChatRequestBody, "repositoryOwner" | "repositoryName" | "repositoryBranch" | "repositoryBaseUrl">,
      harnessId: ReturnType<typeof resolveRuntimeHarnessId>,
    ): ChatRequestBody =>
      parseChatRequestBody({
        sessionId: identity.sessionId,
        runId: identity.runId,
        clientMessageId,
        mode,
        productMode,
        harnessId,
        harnessSelection,
        ...handoff,
        ...(config ? {
          providerId: config.providerId,
          modelId: config.modelId,
          reasoningEffort: resolveReasoningEffortForRequest(
            config.providerId, config.modelId, selectedModelEfforts,
          ),
        } : {}),
        identity: {
          workspaceId: identity.workspaceId,
          threadId: identity.threadId,
          turnId: identity.turnId,
          runAttemptId: identity.runAttemptId,
          ...(identity.revisionOfTurnId
            ? { revisionOfTurnId: identity.revisionOfTurnId }
            : {}),
        },
        ...repositoryFields,
      }),
    [mode, productMode, selectedModelEfforts],
  );

  const pushChatRequestDebugEvent = useCallback(
    (
      message: ChatAppendMessage,
      requestBody: ChatRequestBody,
      config: TurnConfig,
    ) => {
      const text = extractTextContent(message.content);
      pushDebugEvent({
        phase: "request",
        summary: "POST /app-server/request (turn/submit)",
        payload: {
          endpoint: "/app-server/request",
          method: "turn/submit",
          requestBody: { ...requestBody, harnessSelection: undefined, expectedCredentialId: undefined },
          clientMessageId: message.id,
          userContentHash: hashLogString(text),
          imageAttachments:
            message.imageMetadata ??
            toRedactedImageMetadataFromParts(message.content),
          resolvedConfig: { source: config.provider?.source ?? (config.retry ? "retry" : "delegated") },
        },
      });
    },
    [pushDebugEvent],
  );

  const submitResolvedMessage = useCallback(
    async (
      message: ChatAppendMessage,
      requestBody: ChatRequestBody,
      attempt: SubmissionAttempt,
      canDispatch: () => boolean,
    ): Promise<void> => {
      if (!isMutationAllowed(attempt.scope)) throw new Error(CONVERSATION_RECOVERY_REASON);
      logClientEvent("chat/submit", "dispatching", {
        runId,
        sessionId,
        scopeKey,
        clientMessageId: message.id,
        requestRunId: requestBody.runId,
        requestSessionId: requestBody.sessionId,
        providerId: requestBody.providerId,
        modelId: requestBody.modelId,
      });
      const acknowledgement = await dispatchHostedConversationSubmission({
        client: guardHostedConversationSubmission(lifecycleClient, () =>
          canDispatch() && sameConversationScope(activeConversationScopeRef.current, attempt.scope) && isMutationAllowed(attempt.scope)),
        attempt,
        request: { ...requestBody, messages: [message] },
        onAcknowledgement: (response) => {
          if (response.httpStatus >= 200 && response.httpStatus < 300 && attempt.responseTupleMatches) {
            dispatchRunSummaryRefresh(runId);
            onServerProjectionAvailable?.();
          }
          logClientEvent("chat/submit", "response", {
            runId,
            sessionId,
            scopeKey,
            clientMessageId: message.id,
            status: attempt.responseStatus,
            tupleMatches: attempt.responseTupleMatches,
          });
        },
      });
      logClientEvent("chat/submit", "returned", {
        runId,
        sessionId,
        scopeKey,
        clientMessageId: message.id,
        runtimeStatus: acknowledgement.runtimeStatus,
      });
    },
    [isMutationAllowed, lifecycleClient, onServerProjectionAvailable, runId, scopeKey, sessionId],
  );

  const appendWithResolution = useCallback(
    async (
      message: ChatAppendMessage,
      revisionTarget?: string,
      expectedLead?: HarnessSelectionResponse | null,
      handoff?: { admissionId?: string; builder?: ReviewedBuilder },
    ): Promise<SubmissionOutcome> => {
      if (!isMutationAllowed()) return { status: "unconfirmed", message: CONVERSATION_RECOVERY_REASON };
      const recordTurn = beginReplyTiming("web");
      const bootstrapScopeKey = runScopeKey;
      const bootstrapScopeGeneration = runScopeGenerationRef.current;
      const bootstrapMountGeneration = mountGenerationRef.current;
      const ownsInvocationScope = () =>
        mountGenerationRef.current === bootstrapMountGeneration &&
        runScopeGenerationRef.current === bootstrapScopeGeneration &&
        isActiveRunScope(bootstrapScopeKey);
      // An explicit send belongs to its original saved task while the user
      // navigates. A run change in the same view still invalidates it.
      const mayDetach = () => Boolean(workspaceContext && canFinishSubmission?.(workspaceContext, runId) &&
        runScopeGenerationRef.current === bootstrapScopeGeneration && isActiveRunScope(bootstrapScopeKey));
      const canDispatch = () => ownsInvocationScope() ||
        (mountGenerationRef.current !== bootstrapMountGeneration && mayDetach());
      const content = extractTextContent(message.content).trim();
      const hasImages = messageHasImageParts(message);
      if (!isWorkspaceExecutionAllowed) {
        return {
          status: "unconfirmed",
          message: "This conversation's workspace is unavailable for new work.",
        };
      }
      if (lead.blocked) return { status: "unconfirmed", message: lead.blocked };
      if (delegated && hasImages) return { status: "unconfirmed", message: "Switch to Native to send images." };
      if ((!content && !hasImages) || (!delegated && status !== "ready")) {
        return {
          status: "unconfirmed",
          message:
            "Chat is still establishing its server-owned turn scope or model settings. Wait a moment, then try again.",
        };
      }
      if (!RunModeSchema.safeParse(mode).success) {
        return {
          status: "unconfirmed",
          message:
            "This chat has an unsupported run mode. Choose Build or Plan before submitting.",
        };
      }
      const intentKey = message.id
        ? `explicit:${message.id}`
        : revisionTarget
          ? `revision:${revisionTarget}`
          : "composer";
      const repositoryFields = workspaceContext?.sessionId === sessionId &&
        workspaceContext.workspaceStatus !== "archived" &&
        workspaceContext.repository
        ? {
            repositoryOwner: workspaceContext.repository.owner,
            repositoryName: workspaceContext.repository.name,
            repositoryBranch: loadSessionBranchPreference(sessionId, workspaceContext.repository.fullName) ?? workspaceContext.selectedBranch ?? undefined,
            repositoryBaseUrl: workspaceContext.repository.repoUrl,
          }
        : {};
      const harnessId = resolveRuntimeHarnessId(sessionId);
      const intentFingerprint = JSON.stringify({
        sessionId,
        content: message.content,
        handoff: handoff && { ...handoff, lead: lead.receipt },
        imageMetadata: message.imageMetadata ?? null,
        revisionTarget: revisionTarget ?? null,
        mode,
        productMode: productMode ?? null,
        providerId: selectedProviderId ?? null,
        credentialId: selectedCredentialId ?? null,
        modelId: selectedModelId ?? null,
        reasoningEffort:
          resolveReasoningEffortForRequest(
            selectedProviderId ?? "",
            selectedModelId ?? "",
            selectedModelEfforts,
          ) ?? null,
        harnessId,
        repository: repositoryFields,
      });
      const activeAttempt = activeSubmissionAttemptRef.current;
      if (
        activeAttempt?.active &&
        activeAttempt.sessionId === sessionId &&
        activeAttempt.runScopeGeneration === bootstrapScopeGeneration
      ) {
        return {
          status: "unconfirmed",
          message:
            "Another submission is still settling for this chat. Wait for it to finish, then retry this intent.",
        };
      }

      const submissionBinding: { attempt: SubmissionAttempt | null } = {
        attempt: null,
      };
      let submittedMessage: (ChatAppendMessage & { id: string }) | null = null;
      const settlePresentedReservation = (reserved: ConversationScope | null) => {
        // A blocked unchanged retry still owns this actual reserved reader.
        // Keep it mounted so a failed dispatch cannot erase known recovery.
        const retained = reserved && requiresRecoveryReview(reserved) ? reserved : null;
        retainedSubmissionScopeRef.current = retained;
        setConversationScope(retained);
        activeConversationScopeRef.current = retained;
        activeScopeKeyRef.current = retained ? conversationScopeKey(retained) : bootstrapScopeKey;
        setPendingUserMessage(null);
        setOptimisticUserMessageId(null);
      };

      try {
        const outcome = await submitConversationMessage<TurnConfig>({
          sessionId,
          runId,
          runScopeGeneration: bootstrapScopeGeneration,
          clientMessageId: message.id,
          intentKey,
          intentFingerprint,
          lifecycleClient,
          readAdmission: resumeConversationScope,
          resolveProviderConfig: async () => {
            // Retry the frozen SDK envelope without consulting a later account or model.
            const wire = submissionBinding.attempt?.wireBody;
            if (wire) {
              const body = WireBody.parse(JSON.parse(wire).params);
              if (handoff && (body.expectedCredentialId !== handoff.admissionId ||
                  body.handoffContext !== (handoff.admissionId && !handoff.builder ? "approved_only" : undefined) ||
                  (handoff.builder && (body.providerId !== handoff.builder.providerId || body.modelId !== handoff.builder.modelId))))
                throw new Error("The saved request does not match the reviewed handoff.");
              delete body.messages;
              return { retry: ChatRequestBodySchema.parse(body) };
            }
            if (expectedLead !== undefined && (expectedLead === null ? Boolean(lead.receipt?.selection)
                : JSON.stringify(expectedLead) !== JSON.stringify(lead.receipt)))
              throw new Error("The agent changed while the first message was queued. Review the selection and send again.");
            const harnessSelection = await lead.capture();
            if (handoff && (harnessSelection?.selection ? handoff.admissionId !== undefined : !handoff.admissionId))
              throw new Error("The reviewed agent changed. Review the handoff again.");
            if (harnessSelection?.selection) return { harnessSelection };
            const config = await resolveProviderConfigFromApi(bootstrapScopeKey);
            if (!config) {
              logClientWarning("chat/submit", "aborted", {
                runId,
                sessionId,
                scopeKey: bootstrapScopeKey,
                reason: "provider-resolution-unavailable",
              });
              return null;
            }
            if (!handoff) return { provider: config, harnessSelection };
            if (!selectedProviderId || !selectedCredentialId || !selectedModelId)
              throw new Error("Confirm a model and account before sending.");
            const account = credentials.find(key => key.status === "connected" &&
              key.providerId === selectedProviderId && key.credentialId === selectedCredentialId);
            return { provider: config, harnessSelection, handoff: approvedNativeHandoff(handoff.builder ?? handoff.admissionId, {
              providerId: selectedProviderId, modelId: selectedModelId,
              credentialId: selectedCredentialId, admissionId: account?.admissionId,
            }, config) };
          },
          onAttemptAcquired: (attempt) => {
            canDetach.current = mayDetach;
            submissionBinding.attempt = attempt;
            receiptSlot.remember(attempt, attempt.scope);
            restoredDraftVersionRef.current = null;
            setUncertainDelivery(null);
            submittedMessage = ensureClientMessageId({
              ...message,
              id: attempt.clientMessageId,
            });
            retainedSubmissionScopeRef.current = attempt.scope;
            activeSubmissionAttemptRef.current = attempt;
            setError(null);
            setScopeRecoveryError(null);
            setIsSubmitting(true);
            setIsStopping(false);
            // A fresh intent clears an older terminal scope. An unchanged retry
            // keeps its exact reserved reader, including known recovery, mounted.
            setConversationScope(attempt.scope);
            activeConversationScopeRef.current = attempt.scope;
            activeScopeKeyRef.current = attempt.scope ? conversationScopeKey(attempt.scope) : bootstrapScopeKey;
            preAdmissionStopKeyRef.current = null;
            stopRequestedRef.current = false;
            setPendingUserMessage({
              scopeKey: bootstrapScopeKey,
              message: buildPendingUserMessage(submittedMessage),
            });
            setOptimisticUserMessageId(submittedMessage.id);
            logClientEvent("chat/pending-user", "projected", {
              runId,
              sessionId,
              scopeKey: bootstrapScopeKey,
              clientMessageId: submittedMessage.id,
              userContentHash: hashLogString(content),
            });
            logClientEvent("chat/submit", "started", {
              runId,
              sessionId,
              scopeKey: bootstrapScopeKey,
              clientMessageId: submittedMessage.id,
              userContentHash: hashLogString(content),
              hasText: Boolean(content),
              imageCount: submittedMessage.imageMetadata?.length ?? 0,
            });
            dispatchRunSummaryRefresh(runId);
          },
          reserveScope: async (attempt) => {
            try {
              if (!isMutationAllowed(attempt.scope)) throw new Error(CONVERSATION_RECOVERY_REASON);
              return await bootstrapConversationScope(
                sessionId,
                attempt.originalRunId,
                attempt.clientMessageId,
                revisionTarget,
              );
            } catch (error) {
              if (
                !attempt.stopRequested &&
                activeSubmissionAttemptRef.current?.token === attempt.token &&
                ownsInvocationScope()
              ) {
                setScopeRecoveryError(
                  error instanceof ConversationScopeHttpError ? error : null,
                );
              }
              throw error;
            }
          },
          onReserved: (scope) => {
            if (!isMutationAllowed(scope)) throw new Error(CONVERSATION_RECOVERY_REASON);
            if (!canDispatch() || !submittedMessage) return false;
            retainedSubmissionScopeRef.current = scope;
            const requestScopeKey = conversationScopeKey(scope);
            activeScopeKeyRef.current = requestScopeKey;
            activeConversationScopeRef.current = scope;
            if (!ownsInvocationScope()) return true;
            recordTurn(scope.turnId);
            setConversationScope(scope);
            setError((current) =>
              isTurnScopeRecoveryError(current) ? null : current,
            );
            publishConversationScopeReady(scope);
            setPendingUserMessage({
              scopeKey: requestScopeKey,
              message: buildPendingUserMessage(submittedMessage, scope),
            });
            return true;
          },
          isStopPending: () =>
            stopRequestedRef.current &&
            preAdmissionStopKeyRef.current === bootstrapScopeKey,
          isInvocationActive: canDispatch,
          onInactiveScopeAfterProviderResolution: () => {
            logClientWarning("chat/submit", "aborted", {
              runId,
              sessionId,
              scopeKey: bootstrapScopeKey,
              reason: "inactive-scope-after-provider-resolution",
            });
          },
          dispatch: async ({ config, scope, clientMessageId, attempt }) => {
            if (!isMutationAllowed(scope)) throw new Error(CONVERSATION_RECOVERY_REASON);
            const dispatchedMessage = ensureClientMessageId({
              ...message,
              id: clientMessageId,
            });
            if (!config.retry && config.harnessSelection && (lead.receipt?.threadId !== scope.threadId ||
                lead.receipt.workspaceId !== scope.workspaceId)) throw new Error("The saved agent belongs to another conversation.");
            const requestBody = config.retry ?? buildChatRequestBody(
              config,
              clientMessageId,
              scope,
              repositoryFields,
              harnessId,
            );
            logClientEvent("chat/submit", "provider-resolved", {
              runId,
              sessionId,
              scopeKey: conversationScopeKey(scope),
              clientMessageId,
              providerId: requestBody.providerId,
              modelId: requestBody.modelId,
              source: config.provider?.source ?? (config.retry ? "retry" : "delegated"),
            });
            pushChatRequestDebugEvent(dispatchedMessage, requestBody, config);
            dispatchRunSummaryRefresh(runId);
            receiptSlot.remember(attempt, scope);
            await submitResolvedMessage(dispatchedMessage, requestBody, attempt, canDispatch);
          },
          interruptAcceptedTurn: async (attempt, scope) => {
            const ownsSubmissionAttempt = () =>
              activeSubmissionAttemptRef.current?.token === attempt.token &&
              ownsInvocationScope();
            try {
              if (!isMutationAllowed(scope)) throw new Error(CONVERSATION_RECOVERY_REASON);
              await interruptAndAwaitTerminal(
                lifecycleClient,
                scope,
                () => {
                  if (ownsSubmissionAttempt()) abortSubmissionTransport();
                },
              );
            } catch (interruptError) {
              if (ownsSubmissionAttempt()) {
                stopRequestedRef.current = false;
                setIsStopping(false);
                setError(
                  "Stop not confirmed yet. Check status or try Stop again.",
                );
              }
              logClientWarning(
                "chat/stop",
                "accepted-turn-interrupt-unsettled",
                {
                  runId: scope.runId,
                  sessionId: scope.sessionId,
                  scopeKey: conversationScopeKey(scope),
                  error:
                    interruptError instanceof Error
                      ? interruptError.message
                      : String(interruptError),
                },
              );
              throw interruptError;
            }
          },
          interruptUnconfirmedTurn: async (attempt, scope) => {
            try {
              if (!isMutationAllowed(scope)) return false;
              await interruptAndAwaitTerminal(
                lifecycleClient,
                scope,
                () => {
                  if (
                    activeSubmissionAttemptRef.current?.token ===
                      attempt.token &&
                    ownsInvocationScope()
                  ) {
                    abortSubmissionTransport();
                  }
                },
              );
              return true;
            } catch (interruptError) {
              logClientWarning("chat/stop", "uncertain-interrupt-failed", {
                runId: scope.runId,
                sessionId: scope.sessionId,
                scopeKey: conversationScopeKey(scope),
                error:
                  interruptError instanceof Error
                    ? interruptError.message
                    : String(interruptError),
              });
              return false;
            }
          },
          onReservationCancelled: (attempt, reserved) => {
            if (
              activeSubmissionAttemptRef.current?.token !== attempt.token ||
              !ownsInvocationScope()
            ) {
              return;
            }
            settlePresentedReservation(reserved);
          },
        });

        const settledAttempt = submissionBinding.attempt;
        receiptSlot.settle(settledAttempt, outcome);
        const ownsSettledAttempt =
          settledAttempt !== null &&
          activeSubmissionAttemptRef.current?.token === settledAttempt.token &&
          ownsInvocationScope();
        if (outcome.status === "accepted") {
          if (ownsSettledAttempt) setError(null);
        } else if (outcome.status === "cancelled" && outcome.admission === "credential-rejected") {
          if (ownsSettledAttempt) setError("The provider account changed. Review the account and confirm again.");
        } else if (
          outcome.status === "unconfirmed" ||
          (outcome.status === "cancelled" &&
            outcome.admission === "unconfirmed")
        ) {
          if (ownsSettledAttempt) {
            settlePresentedReservation(settledAttempt.scope);
            if (settledAttempt.scope && (settledAttempt.dispatched || settledAttempt.hadPriorDispatch)) {
              setUncertainDelivery({
                scope: settledAttempt.scope, id: settledAttempt.clientMessageId,
                message: outcome.status === "unconfirmed" ? outcome.message : STOPPED_UNCONFIRMED,
              });
            }
            if (outcome.status === "unconfirmed") setError(outcome.message);
          }
        }
        return outcome;
      } finally {
        const settledAttempt = submissionBinding.attempt;
        const ownsSettlement =
          settledAttempt !== null &&
          activeSubmissionAttemptRef.current?.token === settledAttempt.token;
        if (ownsSettlement) {
          activeSubmissionAttemptRef.current = null;
          canDetach.current = null;
        }
        if (ownsSettlement && settledAttempt !== null && ownsInvocationScope()) {
          setIsSubmitting(false);
          setIsStopping(false);
          stopRequestedRef.current = false;
          logClientEvent("chat/submit", "settled", {
            runId,
            sessionId,
            scopeKey: activeScopeKeyRef.current,
            clientMessageId: settledAttempt.clientMessageId,
          });
        }
      }
    },
    [
      buildChatRequestBody,
      credentials,
      delegated,
      lead,
      receiptSlot,
      canFinishSubmission,
      isWorkspaceExecutionAllowed,
      isMutationAllowed,
      requiresRecoveryReview,
      isActiveRunScope,
      lifecycleClient,
      mode,
      productMode,
      pushChatRequestDebugEvent,
      resolveProviderConfigFromApi,
      runId,
      runScopeKey,
      sessionId,
      selectedCredentialId,
      selectedModelEfforts,
      selectedModelId,
      selectedProviderId,
      status,
      abortSubmissionTransport,
      submitResolvedMessage,
      workspaceContext,
    ],
  );

  const shouldBlockSubmit = useCallback(
    (content: string, hasImages: boolean) =>
      (!content && !hasImages) || canonicalRunLoading || !isModelConfigReady,
    [canonicalRunLoading, isModelConfigReady],
  );

  const clearChatInput = useCallback(() => {
    latestComposerInputRef.current = "";
    updateChatInput("", handleInputChange);
  }, [handleInputChange]);
  useEffect(() => {
    if (uncertainDelivery?.scope.sessionId === sessionId) void refreshConversationScope(false);
  }, [uncertainDelivery, sessionId, refreshConversationScope]);
  useEffect(() => {
    if (!uncertainDelivery || uncertainDelivery.scope.sessionId !== sessionId ||
        !hasSubmissionReceipt(verifiedMessages, uncertainDelivery.id, uncertainDelivery.scope)) return;
    // Only the version restored by this failed send can be cleared. A newer
    // edit, even one with identical text, remains a separate user intent.
    if (composerInputVersionRef.current === restoredDraftVersionRef.current) clearChatInput();
    receiptSlot.remove(uncertainDelivery.id);
    retireSubmissionIntent(sessionId, uncertainDelivery.id);
    setUncertainDelivery(null);
    setError(current => current === uncertainDelivery.message ? null : current);
  }, [verifiedMessages, sessionId, uncertainDelivery, clearChatInput, receiptSlot]);
  const commitConversationScope = useCallback((scope: ConversationScope) => {
    activeScopeKeyRef.current = conversationScopeKey(scope);
    activeConversationScopeRef.current = scope;
    setConversationScope(scope);
  }, []);
  const { submitFollowUp: submitFollowUpCommand, resumeInterruptedTurn: resumeInterruptedTurnCommand, applyStartedQueueReceipt } =
    useConversationInputCommands({
      readLead: lead.capture,
      sessionId,
      runId,
      onRunIdChange,
      mode,
      productMode,
      selectedProviderId,
      selectedModelId,
      selectedModelEfforts,
      lifecycleClient,
      scopeRef: activeConversationScopeRef,
      runScopeRef: activeRunScopeKeyRef,
      generationRef: runScopeGenerationRef,
      isActiveRunInvocation,
      clearInput: clearChatInput,
      latestInputRef: latestComposerInputRef,
      inputVersionRef: composerInputVersionRef,
      setError,
      commitScope: commitConversationScope,
      isMutationAllowed,
    });
  const submitFollowUp = useCallback((text: string, attachments: ChatSubmitAttachments | undefined, delivery: "queue" | "steer") => {
    if (!isWorkspaceExecutionAllowed) {
      setError("This conversation's workspace is unavailable for new work.");
      return Promise.resolve(false);
    }
    return submitFollowUpCommand(text, attachments, delivery);
  }, [isWorkspaceExecutionAllowed, submitFollowUpCommand]);
  const resumeInterruptedTurn = useCallback((expectedTerminalSequence: number) => {
    if (!isWorkspaceExecutionAllowed) {
      setError("This conversation's workspace is unavailable for new work.");
      return Promise.resolve(false);
    }
    return resumeInterruptedTurnCommand(expectedTerminalSequence);
  }, [isWorkspaceExecutionAllowed, resumeInterruptedTurnCommand]);

  const restoreChatInput = useCallback(
    (value: string) => {
      updateChatInput(value, handleInputChange);
    },
    [handleInputChange],
  );

  const handleSubmitFailure = useCallback(
    (
      error: unknown,
      requestScopeKey: string,
      originalInput: string,
      composerToken: string,
      scopeGeneration: number,
    ) => {
      if (
        activeComposerSubmissionRef.current !== composerToken ||
        (!isActiveRunInvocation(requestScopeKey, scopeGeneration) &&
          (runScopeGenerationRef.current !== scopeGeneration ||
            !isActiveScope(requestScopeKey)))
      ) {
        return;
      }
      if (composerInputVersionRef.current === clearedDraftVersionRef.current) {
        restoreChatInput(originalInput);
        restoredDraftVersionRef.current = composerInputVersionRef.current;
      }
      // A successful bootstrap replaces the pre-admission scope key with the
      // canonical turn scope. If the subsequent transport request is rejected,
      // this handler still owns the only active submission and must clear that
      // projection as well; otherwise the UI remains stuck on "Starting".
      setPendingUserMessage(null);
      setOptimisticUserMessageId(null);
      const message =
        error instanceof Error
          ? normalizeChatErrorMessage(error)
          : "Failed to send message.";
      setError(message);
      logClientWarning("chat/submit", "failed", {
        runId,
        sessionId,
        scopeKey: requestScopeKey,
        error: message,
      });
      pushDebugEvent({
        phase: "error",
        summary: message,
        payload: {
          source: "appendWithResolution",
          error:
            error instanceof Error ? error.message : "Unknown append error",
        },
      });
      logClientWarning("chat/submit", "append-failed", {
        runId,
        sessionId,
        scopeKey: requestScopeKey,
        error: error instanceof Error ? error.message : "Unknown append error",
      });
    },
    [
      isActiveScope,
      isActiveRunInvocation,
      pushDebugEvent,
      restoreChatInput,
      runId,
      sessionId,
    ],
  );

  const submitPreparedInput = useCallback(
    async (
      message: ChatAppendMessage,
      requestScopeKey: string,
      originalInput: string,
      composerToken: string,
      scopeGeneration: number,
      builder?: ReviewedBuilder,
    ): Promise<boolean> => {
      const outcome = await appendWithResolution(message, undefined, undefined,
        builder && { admissionId: builder.admissionId, builder });
      if (outcome.status === "accepted") return true;
      if (outcome.status === "cancelled" && outcome.admission === "accepted")
        return true;
      const stillOwnsComposer =
        activeComposerSubmissionRef.current === composerToken &&
        isActiveRunInvocation(requestScopeKey, scopeGeneration);
      if (!stillOwnsComposer) return false;
      if (outcome.status === "unconfirmed") {
        handleSubmitFailure(
          new Error(outcome.message),
          requestScopeKey,
          originalInput,
          composerToken,
          scopeGeneration,
        );
      } else if (
        outcome.status === "cancelled" &&
        outcome.admission === "unconfirmed"
      ) {
        handleSubmitFailure(
          new Error(STOPPED_UNCONFIRMED),
          requestScopeKey,
          originalInput,
          composerToken,
          scopeGeneration,
        );
      } else {
        if (composerInputVersionRef.current === clearedDraftVersionRef.current)
          restoreChatInput(originalInput);
      }
      return false;
    },
    [
      appendWithResolution,
      handleSubmitFailure,
      isActiveRunInvocation,
      restoreChatInput,
    ],
  );

  const handleSubmit = useCallback(
    async (
      e?: FormEvent,
      attachments?: ChatSubmitAttachments,
      builder?: ReviewedBuilder,
    ): Promise<boolean> => {
      e?.preventDefault();
      if (!isMutationAllowed()) {
        setError(CONVERSATION_RECOVERY_REASON);
        return false;
      }
      if (!isWorkspaceExecutionAllowed) {
        setError("This conversation's workspace is unavailable for new work.");
        return false;
      }
      const originalInput = input;
      const trimmedInput = input.trim();
      const imageAttachments = attachments?.imageAttachments ?? [];
      if (shouldBlockSubmit(trimmedInput, imageAttachments.length > 0)) {
        logClientWarning("chat/submit", "blocked", {
          runId,
          sessionId,
          hasText: Boolean(trimmedInput),
          imageCount: imageAttachments.length,
          isLoading: canonicalRunLoading,
          isSubmitting,
          isStopping,
          isModelConfigReady,
        });
        return false;
      }
      const requestScopeKey = runScopeKey;
      const scopeGeneration = runScopeGenerationRef.current;
      const composerToken = crypto.randomUUID();
      activeComposerSubmissionRef.current = composerToken;
      clearChatInput();
      restoredDraftVersionRef.current = null;
      clearedDraftVersionRef.current = composerInputVersionRef.current;
      return submitPreparedInput(
        buildChatAppendMessage(trimmedInput, imageAttachments),
        requestScopeKey,
        originalInput,
        composerToken,
        scopeGeneration,
        builder,
      );
    },
    [
      clearChatInput,
      input,
      canonicalRunLoading,
      isModelConfigReady,
      isMutationAllowed,
      isWorkspaceExecutionAllowed,
      isStopping,
      isSubmitting,
      runId,
      runScopeKey,
      sessionId,
      shouldBlockSubmit,
      submitPreparedInput,
    ],
  );

  const { retryContinuation } = activeTurnProjection;
  const stop = useCallback(() => {
    if (!isInterruptAllowed(activeConversationScopeRef.current)) {
      setError(CONVERSATION_RECOVERY_REASON);
      return;
    }
    if (stopRequestedRef.current) {
      return;
    }
    const requestRunId = runId;
    const stopGeneration = renderedScopeGeneration;
    const requestScope = activeConversationScopeRef.current;
    const submissionAttempt = activeSubmissionAttemptRef.current;
    const stopOwnsInvocation = () =>
      isActiveRunInvocation(runScopeKey, stopGeneration) &&
      (submissionAttempt
        ? activeSubmissionAttemptRef.current === null ||
          activeSubmissionAttemptRef.current.token === submissionAttempt.token
        : activeSubmissionAttemptRef.current === null &&
          (!requestScope ||
            activeConversationScopeRef.current?.turnId ===
              requestScope.turnId));
    stopRequestedRef.current = true;
    if (submissionAttempt) submissionAttempt.stopRequested = true;
    setIsSubmitting(false);
    setIsStopping(true);
    dispatchRunSummaryRefresh(requestRunId);

    const cancelRun = async (): Promise<void> => {
      try {
        if (submissionAttempt && !submissionAttempt.dispatched) {
          preAdmissionStopKeyRef.current = runScopeKey;
          if (stopOwnsInvocation()) abortSubmissionTransport();
          setPendingUserMessage(null);
          setOptimisticUserMessageId(null);
        } else if (submissionAttempt?.dispatched) {
          // The submission owns reconciliation. It will interrupt this exact
          // reservation only if the response and canonical evidence are both
          // absent after transport cancellation.
          if (stopOwnsInvocation()) abortSubmissionTransport();
        } else if (requestScope) {
          if (!isInterruptAllowed(requestScope)) throw new Error("The selected task changed before Stop.");
          await interruptAndAwaitTerminal(lifecycleClient, requestScope, () => {
            if (stopOwnsInvocation()) abortSubmissionTransport();
          });
          if (stopOwnsInvocation()) retryContinuation();
        } else {
          preAdmissionStopKeyRef.current = runScopeKey;
          if (stopOwnsInvocation()) abortSubmissionTransport();
          setPendingUserMessage(null);
          setOptimisticUserMessageId(null);
        }
        dispatchRunSummaryRefresh(requestRunId);
      } catch (error) {
        if (stopOwnsInvocation()) {
          stopRequestedRef.current = false;
          setError("Stop not confirmed yet. Check status or try Stop again.");
          logClientWarning("chat/stop", "interrupt-failed", {
            runId: requestRunId,
            scopeKey: scopeKey,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (stopOwnsInvocation() && !submissionAttempt?.active) {
          setIsStopping(false);
          stopRequestedRef.current = false;
        }
      }
    };

    void cancelRun();
  }, [
    isInterruptAllowed,
    retryContinuation,
    isActiveRunInvocation,
    lifecycleClient,
    runId,
    runScopeKey,
    renderedScopeGeneration,
    scopeKey,
    abortSubmissionTransport,
  ]);

  const reviseTurn = useCallback(
    async (turnId: string, content: string): Promise<boolean> => {
      const parsedTurnId = TurnIdSchema.safeParse(turnId);
      const trimmed = content.trim();
      if (!parsedTurnId.success || !trimmed) return false;
      const outcome = await appendWithResolution(
        { role: "user", content: trimmed },
        parsedTurnId.data,
      );
      return outcome.status === "accepted";
    },
    [appendWithResolution],
  );

  return {
    prepareHostedMutation,
    optimisticUserMessage,
    optimisticUserMessageId,
    input,
    handleInputChange,
    handleSubmit,
    submitFollowUp,
    append: appendWithResolution,
    isLoading: canonicalRunLoading,
    stop,
    runId,
    scope: activeConversationScope,
    serverTurnId,
    activeTurnProjection,
    resetRun,
    isModelConfigReady,
    pendingReceiptId: uncertainDelivery?.scope.sessionId === sessionId ? uncertainDelivery.id : null,
    error: error ?? (!isSubmitting && !isStopping ? receiptNotice : null),
    scopeRecoveryError,
    retryScopeRead,
    clearNonCanonicalError,
    debugEvents,
    reviseTurn,
    resumeInterruptedTurn,
    applyStartedQueueReceipt,
  };
}

function extractTextContent(content: ChatUserContent): string {
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function buildPendingUserMessage(
  message: ChatAppendMessage,
  identity?: ConversationScope,
): Message {
  const metadata = {
    ...(identity
      ? {
          canonicalIdentity: {
            workspaceId: identity.workspaceId,
            threadId: identity.threadId,
            turnId: identity.turnId,
            runAttemptId: identity.runAttemptId,
          },
        }
      : {}),
    ...(message.imageMetadata
      ? { imageAttachments: message.imageMetadata }
      : {}),
  };
  return {
    id: message.id ?? createClientMessageId(),
    role: "user",
    // Preserve typed image parts for the optimistic transcript. The server
    // intentionally redacts image bytes from durable transcript rows; this
    // gives the current turn a real preview without creating a second store.
    content: message.content as Message["content"],
    createdAt: new Date(),
    ...(Object.keys(metadata).length > 0 ? { data: { metadata } } : {}),
  } as Message;
}

function ensureClientMessageId(
  message: ChatAppendMessage,
): ChatAppendMessage & {
  id: string;
} {
  return {
    ...message,
    id: message.id ?? createClientMessageId(),
  };
}

function createClientMessageId(): string {
  return `client_msg_${crypto.randomUUID()}`;
}

function hashLogString(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function messageHasImageParts(message: ChatAppendMessage): boolean {
  return Array.isArray(message.content)
    ? message.content.some((part) => part.type === "image")
    : false;
}

function toRedactedImageMetadataFromParts(content: ChatUserContent) {
  if (!Array.isArray(content)) {
    return [];
  }
  const syntheticAttachments = content
    .filter((part) => part.type === "image")
    .map((part, index) => ({
      id: `image-${index + 1}`,
      name: part.name,
      mediaType: part.mimeType as ChatImageAttachment["mediaType"],
      byteSize: 0,
      source: "paste" as const,
      dataUrl: "",
      previewUrl: "",
    }));
  return toRedactedImageMetadata(syntheticAttachments);
}

function updateChatInput(
  value: string,
  handleInputChange: (e: ChangeEvent<HTMLTextAreaElement>) => void,
): void {
  handleInputChange({
    target: { value },
  } as ChangeEvent<HTMLTextAreaElement>);
}
