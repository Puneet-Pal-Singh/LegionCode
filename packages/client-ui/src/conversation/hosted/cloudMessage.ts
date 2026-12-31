import {
  ConversationScopeHttpError, dispatchHostedConversationSubmission, findSubmissionAttempt,
  interruptAndAwaitTerminal, RunIdSchema, submitConversationMessage, type ConversationScope,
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

/** A tool-free turn on an existing run. Keep the request ID and text together until confirmed. */
export async function sendCloudMessage(
  host: CloudHost, target: HostedSession, text: string, requestId: string, active: (() => boolean) & {
    resolved?: (id: string) => void;
    beforeWrite?: () => void;
    admitted?: () => void;
  },
): Promise<ConversationScope> {
  const { client, owner } = host;
  const guard = () => {
    if (!active()) throw new Error("Cloud chat changed before delivery.");
  };
  guard();
  active.resolved?.(target.id);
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
  const retained = findSubmissionAttempt(sessionId, requestId);
  if (retained?.scope || retained?.hadPriorDispatch) active.beforeWrite?.();
  const current = await readWorkerScope(client, session, AbortSignal.timeout(30_000)).catch(error => {
    // Only a retained reservation of this exact message can recover a pending prompt.
    if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED" &&
        retained?.scope?.turnId === turnId && retained.originalRunId === runId) return "reserved" as const;
    throw error;
  });
  guard();
  if (current !== "reserved" && current?.turnId === turnId) {
    active.admitted?.();
    return current;
  }
  if (!current || !session.lastTerminalTurnId || session.lastTerminalTurnId !== target.lastTerminalTurnId ||
      (current !== "reserved" && current.turnId !== session.lastTerminalTurnId) || session.activeRunId ||
      session.waitingForInputTurnId || !["completed", "failed", "idle"].includes(session.status)) {
    throw new Error("Wait for the latest turn to finish before messaging this chat.");
  }

  const stop = async (_: unknown, scope: ConversationScope) => {
    guard();
    await interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, scope, identity),
      interruptTurn: request => client.interruptTurn(request) }, scope, () => undefined);
  };
  const outcome = await submitConversationMessage({
    sessionId, runId, clientMessageId: requestId, runScopeGeneration: 0,
    intentKey: "explicit:" + requestId, intentFingerprint: JSON.stringify([identity.submissionKey, requestId, prompt]),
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
    onReservationCancelled: () => undefined, onAttemptAcquired: () => undefined,
    reserveScope: async () => {
      guard();
      active.beforeWrite?.();
      return scopeFor(await client.reserveTurnScope({ sessionId, runId, clientMessageId: requestId }));
    },
    onReserved: scope => active() && scope.turnId === turnId && scopeFor(scope).runId === runId,
    dispatch: async ({ attempt, scope, config }) => {
      active.beforeWrite?.();
      await dispatchHostedConversationSubmission({ attempt, client: hostedSubmissionClient(client, guard),
        request: hostedNativeRequest(config, scope, context) });
    },
    interruptAcceptedTurn: stop,
    interruptUnconfirmedTurn: async (attempt, scope) => { await stop(attempt, scope); return true; },
  });
  if (outcome.status !== "accepted" || outcome.scope.turnId !== turnId ||
      outcome.scope.sessionId !== sessionId || outcome.scope.runId !== runId) {
    throw new Error("Message delivery is unconfirmed. Recheck the same request in the destination chat.");
  }
  const admitted = scopeFor(outcome.scope);
  active.admitted?.();
  return admitted;
}
