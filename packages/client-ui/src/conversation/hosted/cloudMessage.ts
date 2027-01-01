import {
  ConversationScopeHttpError, dispatchHostedConversationSubmission, findSubmissionAttempt,
  interruptAndAwaitTerminal, RunIdSchema, sameConversationScope, submitConversationMessage,
  type ConversationScope, type SubmissionAttempt,
} from "@legioncode/sdk";
import { cloudReportSender, turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";
import { readWorkerScope } from "./cloudWorkerScope.js";
import {
  assertHostedWorkspace, captureHostedNativeDraft, hostedConversationIdentity, hostedConversationScope,
  hostedLifecycleClient, hostedNativeRequest, hostedSubmissionClient,
} from "./hostedNativeConversation.js";

async function verifyRecipient(host: CloudHost, target: HostedSession, requestId: string) {
  const { client, owner, workspaceId, source } = host;
  const sender = cloudReportSender(requestId);
  if (!sender || !owner || !workspaceId || target.workspaceId !== workspaceId || target.userId !== owner ||
      !target.threadId || !target.latestRunId || target.archivedAt || !target.repository) {
    throw new Error("Select an existing Cloud chat in this project.");
  }
  // Refresh both endpoints before delivery. A cached sidebar row can survive
  // archival, account changes or a different task being selected.
  const sessions = await client.listSessions({ includeActivity: true });
  const owned = (id: string) => sessions.find(row => row.id === id && row.userId === owner &&
    row.workspaceId === workspaceId && row.repository === target.repository && !row.archivedAt);
  const recipient = owned(target.id);
  if (!recipient || recipient.threadId !== target.threadId || recipient.latestRunId !== target.latestRunId ||
      recipient.dispatch?.requestId !== target.dispatch?.requestId) {
    throw new Error("The destination changed. Refresh the Cloud chat.");
  }
  if (source.kind === "local") {
    const dispatch = recipient.dispatch;
    if (sender !== recipient.id || dispatch?.owner !== owner || dispatch.source.kind !== "local" ||
        dispatch.source.id !== source.id) throw new Error("Select a worker linked to this local chat.");
  } else if (source.id !== sender || sender === recipient.id || !owned(sender)) {
    throw new Error("Choose two available chats in the same Cloud project.");
  }
  return recipient;
}

// Lives only with the originating private claim. The SDK owns the reservation.
export interface CloudMessageRecovery {
  binding?: string;
  previous?: ConversationScope;
  reservation?: ConversationScope;
  attempt?: Pick<SubmissionAttempt, "sessionId" | "clientMessageId" | "token">;
  blocked?: boolean;
}

/** A tool-free turn on an existing run. Keep the request ID and text together until confirmed. */
export async function sendCloudMessage(
  host: CloudHost, target: HostedSession, text: string, requestId: string, active: (() => boolean) & {
    cloud?: CloudMessageRecovery;
    resolved?: (id: string) => void;
    admitted?: () => void;
  },
): Promise<ConversationScope> {
  const { client, owner } = host;
  const guard = () => {
    if (!active()) throw new Error("Cloud chat changed before delivery.");
  };
  guard();
  active.resolved?.(target.id);
  const recovery = active.cloud;
  if (recovery) {
    const binding = JSON.stringify([target.id, target.threadId, target.latestRunId, target.repository,
      target.dispatch?.requestId, requestId]);
    recovery.binding ??= binding;
    if (recovery.blocked || recovery.binding !== binding) throw new Error("Cloud destination changed");
  }
  const prompt = text.trim();
  if (!prompt) throw new Error("Enter a message.");
  const session = await verifyRecipient(host, target, requestId);
  guard();
  const sessionId = session.id;
  const runId = RunIdSchema.parse(session.latestRunId);
  const turnId = turnIdFromRunId(runId, requestId);
  if (!turnId.endsWith("__turn__" + requestId)) throw new Error("This run cannot preserve the message identity.");
  const identity = hostedConversationIdentity({
    client, session, runId, enabled: true, binding: { accountId: owner, target: "cloud", generation: 0 },
  });
  if (!identity.enabled) throw new Error("Reconnect the original Cloud account.");
  const context = await client.getSessionWorkspaceContext(sessionId, runId);
  guard();
  assertHostedWorkspace(identity, context);
  if (context.workspaceStatus !== "active" || context.repository?.fullName !== session.repository ||
      (session.dispatch && context.repository?.providerRepoId !== session.dispatch.destination.repositoryId)) {
    throw new Error("Cloud project access changed.");
  }
  const scopeFor = (value: unknown) => hostedConversationScope(identity, value, context);
  const intentKey = "explicit:" + requestId;
  const intentFingerprint = JSON.stringify([identity.submissionKey, requestId, prompt]);
  const reserved = recovery?.reservation;
  const matches = (attempt: SubmissionAttempt) => attempt.sessionId === sessionId &&
    attempt.originalRunId === runId && attempt.runScopeGeneration === 0 && attempt.clientMessageId === requestId &&
    attempt.intentKey === intentKey && attempt.intentFingerprint === intentFingerprint &&
    !attempt.stopRequested && attempt.responseStatus === null && !attempt.dispatched && !attempt.hadPriorDispatch && attempt.wireBody === null;
  const retained = findSubmissionAttempt(sessionId, requestId);
  const blocked = (): never => {
    if (recovery) recovery.blocked = true;
    throw new Error("Cannot verify the original Cloud submission.");
  };
  const current = await readWorkerScope(client, session, AbortSignal.timeout(30_000)).catch(error => {
    // Only a retained reservation of this exact message can recover a pending prompt.
    if (error instanceof ConversationScopeHttpError && error.status === 409 &&
        error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") {
      if (retained?.scope?.turnId === turnId && retained.originalRunId === runId &&
          (!recovery || sameConversationScope(reserved, retained.scope))) return "reserved" as const;
      return blocked();
    }
    throw error;
  });
  guard();
  if (current !== "reserved" && current?.turnId === turnId) {
    if (reserved && !sameConversationScope(current, reserved)) return blocked();
    active.admitted?.();
    return current;
  }
  if (recovery) {
    if (retained && (retained.active || retained.token !== recovery.attempt?.token || !matches(retained))) return blocked();
    if (reserved ? !sameConversationScope(reserved, retained?.scope) : retained?.scope) return blocked();
    // A reservation is not an admission. The latest admitted scope can still
    // be the preceding terminal turn. Never resume on top of a later turn.
    if (reserved && (!recovery.previous || recovery.previous.turnId !== session.lastTerminalTurnId ||
        (current !== "reserved" && !sameConversationScope(current, recovery.previous)))) return blocked();
  }
  if (!current || !session.lastTerminalTurnId || session.lastTerminalTurnId !== target.lastTerminalTurnId ||
      (current !== "reserved" && current.turnId !== session.lastTerminalTurnId) || session.activeRunId ||
      session.waitingForInputTurnId || !["completed", "failed", "idle"].includes(session.status)) {
    throw new Error("Wait for the latest turn to finish before messaging this chat.");
  }

  if (recovery && current !== "reserved") recovery.previous = current;
  const stop = async (_: unknown, scope: ConversationScope) => {
    guard();
    await interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, scope, identity),
      interruptTurn: request => client.interruptTurn(request) }, scope, () => undefined);
  };
  let acquired = false;
  const outcome = await submitConversationMessage({
    sessionId, runId, clientMessageId: requestId, runScopeGeneration: 0,
    intentKey, intentFingerprint,
    lifecycleClient: hostedLifecycleClient(client, undefined, identity),
    readAdmission: async (_, __, signal) => {
      const saved = await client.getTurnScope({ sessionId, runId }, signal);
      return saved && scopeFor(saved);
    },
    resolveProviderConfig: async () => {
      const { providerId, modelId } = await client.resolveProviderPreferences(runId, { sessionId });
      return captureHostedNativeDraft({ id: requestId, prompt,
        configuration: { providerId, modelId, mode: "plan", productMode: "ask_always" } });
    },
    isInvocationActive: active, isStopPending: () => false,
    onInactiveScopeAfterProviderResolution: () => undefined,
    onReservationCancelled: () => undefined,
    onAttemptAcquired: attempt => {
      // The registry can change during the status read. Check the attempt
      // actually acquired before the SDK can reserve or dispatch anything.
      if (recovery && (!matches(attempt) ||
          (reserved ? !sameConversationScope(reserved, attempt.scope) : attempt.scope !== null))) blocked();
      if (recovery) recovery.attempt = { sessionId, clientMessageId: requestId, token: attempt.token };
      acquired = true;
    },
    reserveScope: async () => {
      guard();
      if (reserved) return blocked();
      // A dropped reservation response is ambiguous. Only the exact retained
      // SDK receipt below can reopen preflight after navigation.
      if (recovery) recovery.blocked = true;
      const scope = scopeFor(await client.reserveTurnScope({ sessionId, runId, clientMessageId: requestId }));
      if (recovery && (scope.turnId !== turnId || scope.revisionOfTurnId || scope.continuationOfTurnId)) return blocked();
      if (recovery) recovery.reservation = scope;
      return scope;
    },
    onReserved: scope => active() && scope.turnId === turnId && scopeFor(scope).runId === runId,
    dispatch: async ({ attempt, scope, config }) => {
      if (recovery && (!matches(attempt) || !sameConversationScope(scope, recovery.reservation))) return blocked();
      // Preparation can fail before the SDK freezes and dispatches the envelope.
      // Keep retry closed until the SDK has finished classifying this attempt.
      if (recovery) recovery.blocked = true;
      await dispatchHostedConversationSubmission({ attempt, client: hostedSubmissionClient(client, () => {
        guard();
        if (recovery && (!attempt.active || attempt.token !== recovery.attempt?.token))
          throw new Error("Cloud submission attempt changed");
      }),
        request: hostedNativeRequest(config, scope, context) });
    },
    interruptAcceptedTurn: stop,
    interruptUnconfirmedTurn: async (attempt, scope) => { await stop(attempt, scope); return true; },
  });
  if (recovery?.reservation && (outcome.status === "inactive" || outcome.status === "unconfirmed")) {
    const saved = findSubmissionAttempt(sessionId, requestId);
    if (!acquired || !saved || saved.active || saved.token !== recovery.attempt?.token || !matches(saved) ||
        !sameConversationScope(saved.scope, recovery.reservation) ||
        (outcome.scope && !sameConversationScope(saved.scope, outcome.scope))) return blocked();
    recovery.blocked = false;
  }
  if (recovery && (outcome.status === "cancelled" || (!acquired && outcome.status !== "accepted"))) return blocked();
  if (outcome.status !== "accepted" || outcome.scope.turnId !== turnId ||
      outcome.scope.sessionId !== sessionId || outcome.scope.runId !== runId) {
    throw new Error("Message delivery is unconfirmed. Recheck the same request in the destination chat.");
  }
  if (recovery?.reservation && !sameConversationScope(outcome.scope, recovery.reservation)) return blocked();
  const admitted = scopeFor(outcome.scope);
  active.admitted?.();
  return admitted;
}
