import { useEffect, useRef, useState } from "react";
import {
  buildConversationTurns,
  ConversationScopeHttpError,
  projectConversationHistoryMessages,
  readConversationHistory,
  readConversationHistoryItems,
  RunIdSchema,
  sameConversationScope,
  replayConversationLifecycleProjection,
  settledTurnCache,
  watchPendingSubmission,
  TurnIdSchema,
  type AppServerClient,
  type ConversationHistoryMessage,
  type ConversationScope,
  type LifecycleProjection,
} from "@legioncode/sdk";
import type { Message } from "@ai-sdk/react";
import type { HostedSessionWorkspaceContext } from "@repo/platform-protocol";
import { convertConversationHistoryMessages } from "../history/conversationHistoryMessages.js";
import {
  assertHostedWorkspace,
  hostedConversationScope,
  hostedLifecycleClient,
  type HostedConversationIdentity,
} from "./hostedNativeConversation.js";

interface HistoryState {
  readonly identity: HostedConversationIdentity;
  readonly revision: number;
  readonly messages: Message[];
  readonly preview?: Message[];
  readonly turns?: ReturnType<typeof buildConversationTurns<Message>>;
  readonly context: HostedSessionWorkspaceContext | null;
  readonly scope: ConversationScope | null;
  readonly terminalReader?: ConversationScope;
  readonly projections: Record<string, LifecycleProjection>;
  readonly ready: boolean;
  readonly error: string | null;
  readonly replayError: string | null;
  readonly scopeRecoveryError: ConversationScopeHttpError | null;
}

function readMessages(
  identity: HostedConversationIdentity,
  signal: AbortSignal,
  onFirstPage?: (rows: ConversationHistoryMessage[]) => void,
) {
  return readConversationHistory((cursor, snapshot) => identity.client.getConversationHistoryPage({
          session: identity.sessionId, limit: 100,
          ...(cursor !== null ? { cursor } : {}),
          ...(snapshot !== null ? { snapshot } : {}),
        }, signal), { signal, onFirstPage });
}

/** Saved transcript/scope reads only. Reconnect never reserves or submits a turn. */
export function useHostedConversationHistory(
  identity: HostedConversationIdentity,
  replay: Pick<AppServerClient, "replayLifecycleEvents">,
) {
  const current = useRef(identity);
  current.current = identity;
  const [revision, setRevision] = useState(0);
  const requestedRevision = useRef(0);
  const [state, setState] = useState<HistoryState | null>(null);
  useEffect(() => {
    if (!identity.enabled) return;
    let mounted = true;
    const unsubscribe = watchPendingSubmission(identity.sessionId, () => {
      if (!mounted || current.current !== identity) return;
      requestedRevision.current += 1;
      setRevision(requestedRevision.current);
    });
    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [identity]);
  useEffect(() => {
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && current.current === identity && requestedRevision.current === revision;
    if (!identity.enabled) return () => controller.abort();
    // Keep the current transcript painted during a same-identity refresh.
    // Scope, context and mutation readiness still require a fresh response.
    setState((previous) => ({ identity, revision, messages: previous?.identity === identity ? previous.messages : [],
      terminalReader: previous?.identity === identity && previous.revision === revision ? previous.terminalReader : undefined,
      context: null, scope: null, projections: {}, ready: false, error: null, replayError: null, scopeRecoveryError: null }));
    void (async () => {
      // A preview is display-only. Wait for the same workspace and turn
      // checks as the full read before showing even the first page.
      let verified = false;
      let prefix: ConversationHistoryMessage[] | undefined;
      const showPreview = () => {
        if (!verified || !prefix || !active()) return;
        const preview = convertConversationHistoryMessages(projectConversationHistoryMessages(prefix));
        prefix = undefined;
        setState((previous) => previous?.identity === identity && previous.revision === revision &&
          !previous.ready && !previous.messages.length && !previous.error
          ? { ...previous, preview } : previous);
      };
      const binding = Promise.all([
        identity.client.getSessionWorkspaceContext(identity.sessionId, identity.runId, controller.signal),
        identity.client.getTurnScope({ sessionId: identity.sessionId, runId: RunIdSchema.parse(identity.runId) }, controller.signal)
          .then((scope) => ({ scope, error: null }))
          .catch((error: unknown) => {
            if (error instanceof ConversationScopeHttpError && error.status === 409 && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") {
              return { scope: null, error };
            }
            throw error;
          }),
      ]).then(([context, restored]) => {
        assertHostedWorkspace(identity, context);
        const scope = restored.scope ? hostedConversationScope(identity, restored.scope, context) : null;
        // Invalidate a superseded reader even if transcript pagination is still pending.
        if (active()) setState(previous => previous?.identity === identity && previous.revision === revision &&
          previous.terminalReader && !sameConversationScope(previous.terminalReader, scope)
          ? { ...previous, terminalReader: undefined } : previous);
        verified = true;
        showPreview();
        return { context, scope, restored };
      });
      const [history, { context, scope, restored }] = await Promise.all([
        readMessages(identity, controller.signal, (rows) => {
          prefix = rows;
          showPreview();
        }),
        binding,
      ]);
      if (!active()) return;
      const messages = convertConversationHistoryMessages(projectConversationHistoryMessages(history.messages));
      const turns = buildConversationTurns(messages);
      const turnIds = [...new Set(turns.flatMap((turn) => {
        const parsed = TurnIdSchema.safeParse(turn.turnId);
        return parsed.success && parsed.data !== scope?.turnId ? [parsed.data] : [];
      }))].reverse();
      const completed = settledTurnCache(identity.client, identity.key);
      const projections: Record<string, LifecycleProjection> = {};
      // Show a previously settled turn during replay only after the fresh
      // workspace, history and attempt all agree. Replay still owns mutations.
      if (scope && scope.turnId === identity.terminalTurnIdAtOpen &&
          turns.some(turn => turn.turnId === scope.turnId)) {
        const saved = completed.read(TurnIdSchema.parse(scope.turnId));
        if (saved?.runtimeAttempt?.threadId === scope.threadId &&
            saved.runtimeAttempt.runAttemptId === scope.runAttemptId) projections[scope.turnId] = saved;
      }
      const pending = turnIds.filter((id) => {
        const saved = completed.read(id);
        if (!saved || (context.threadId && saved.runtimeAttempt?.threadId !== context.threadId)) return true;
        projections[id] = saved;
        return false;
      });
      setState({ identity, revision, messages, turns, context, scope, projections, ready: true, error: null, replayError: null, scopeRecoveryError: restored.error });
      // A single reader for the missing history, never a background live poller.
      const lifecycleClient = hostedLifecycleClient(replay, undefined, identity);
      await readConversationHistoryItems(pending, {
        concurrency: 4,
        signal: controller.signal,
        read: (turnId, signal) => replayConversationLifecycleProjection({ turnId, lifecycleClient, signal }),
        publish: (turnId, result) => {
          if (!active()) return;
          const projection = result.status === "fulfilled" ? result.value : null;
          if (result.status === "rejected" || (context.threadId && projection?.runtimeAttempt &&
              projection.runtimeAttempt.threadId !== context.threadId)) {
            setState(previous => previous?.identity === identity && previous.revision === revision
              ? { ...previous, replayError: "Saved workflow could not be read for this chat." } : previous);
            return;
          }
          if (!projection) return;
          completed.remember(projection);
          setState(previous => previous?.identity === identity && previous.revision === revision
            ? { ...previous, projections: { ...previous.projections, [turnId]: projection } } : previous);
        },
      });
    })().catch((error: unknown) => {
      if (!active()) return;
      controller.abort();
      setState({ identity, revision, messages: [], context: null, scope: null, projections: {}, ready: false,
        error: error instanceof Error ? error.message : "Saved hosted conversation could not be read.", replayError: null, scopeRecoveryError: null });
    });
    return () => controller.abort();
  }, [identity, revision, replay]);
  const visible = identity.enabled && state?.identity === identity && state.revision === requestedRevision.current ? state : null;
  const needsRecovery = Boolean(visible?.error || visible?.replayError || visible?.scopeRecoveryError);
  useEffect(() => {
    if (!needsRecovery) return;
    const retry = () => {
      if (current.current !== identity || requestedRevision.current !== revision) return;
      requestedRevision.current += 1;
      setRevision(requestedRevision.current);
    };
    window.addEventListener("online", retry, { once: true });
    return () => window.removeEventListener("online", retry);
  }, [needsRecovery, identity, revision]);
  return {
    messages: identity.enabled && state?.identity === identity ? state.messages : [],
    preview: visible?.preview,
    turns: visible?.turns,
    workspaceContext: visible?.context ?? null,
    scope: visible?.scope ?? null,
    terminalReader: visible?.terminalReader,
    projections: visible?.projections ?? {},
    historyReady: visible?.ready === true,
    loading: identity.enabled && !visible?.ready && !visible?.error,
    historyError: identity.error ?? visible?.error ?? null,
    replayError: visible?.replayError ?? null,
    scopeRecoveryError: visible?.scopeRecoveryError ?? null,
    isReadable: () => current.current === identity && identity.enabled && state?.identity === identity &&
      state.ready && state.revision === requestedRevision.current,
    refreshMessages: (signal: AbortSignal) => {
      // Keep the active lifecycle subscription and historical projections mounted.
      // A full reload or binding change supersedes this message-only read.
      const valid = () => !signal.aborted && current.current === identity && requestedRevision.current === revision;
      if (!visible?.ready || !valid()) return;
      void readMessages(identity, signal).then((history) => {
        if (!valid()) return;
        const messages = convertConversationHistoryMessages(projectConversationHistoryMessages(history.messages));
        setState((previous) => previous?.identity === identity && previous.revision === revision
          ? { ...previous, messages, turns: buildConversationTurns(messages), error: null } : previous);
      }).catch((error: unknown) => {
        if (!valid()) return;
        setState((previous) => previous?.identity === identity && previous.revision === revision
          ? { ...previous, error: error instanceof Error ? error.message : "Could not refresh messages." } : previous);
      });
    },
    reload: (terminalReader?: ConversationScope) => {
      if (current.current !== identity || !identity.enabled) return;
      requestedRevision.current += 1;
      const next = requestedRevision.current;
      if (terminalReader) setState(previous => previous?.identity === identity
        ? { ...previous, revision: next, terminalReader, ready: false, context: null, scope: null } : previous);
      setRevision(next);
    },
  };
}
