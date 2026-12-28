import { isCloudExploreRun, runIdFromTurnId, RunIdSchema, turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import { findSubmissionAttempt, findSubmissionIntent } from "./submission-attempt-registry.js";
import type { AppServerClient } from "./app-server-client.js";
import type { ConversationScope } from "./conversation-scope.js";
import { interruptAndAwaitTerminal } from "./conversation-interruption.js";
import { submitConversationMessage } from "./conversation-submission.js";
import { dispatchHostedConversationSubmission } from "./hosted-conversation-submission.js";
import {
  hostedConversationIdentity, hostedConversationScope, hostedLifecycleClient,
  hostedChatRequest, hostedSubmissionClient, type HostedTextDraft,
} from "./hosted-conversation.js";

export type CloudModel = Readonly<{ providerId?: string; modelId?: string }>;

export class CloudTurnError extends Error {
  constructor(readonly step: "resolve the worker model" | "reserve the worker turn" | "confirm delivery of the assignment", status?: string) {
    super(`Couldn’t ${step}${status ? " (" + status + ")" : ""}. Recheck to continue this same worker.`);
  }
}

interface CloudExecution {
  client: AppServerClient;
  session: HostedSession;
  owner: string;
  runId: string;
  requestId: string;
  prompt: string;
  first?: HostedTextDraft["firstTurnRepository"];
  /** Latest authenticated turn/scope for an explicit follow-up on the saved run. */
  followUpTo?: ConversationScope;
  selection?: CloudModel;
  active: () => boolean;
}

// Desktop, Web and CLI use the same provider resolution, reservation and
// admission receipt. A saved chat alone is never evidence of a started turn.
export async function executeCloudTurn(input: CloudExecution): Promise<ConversationScope> {
  const { client, session, owner, requestId, first, active } = input;
  let { selection } = input;
  const { id: sessionId, workspaceId } = session;
  const prompt = input.prompt.trim();
  const runId = RunIdSchema.parse(input.runId);
  const explore = isCloudExploreRun(runId);
  const prior = input.followUpTo;
  if (prior && (first || session.latestRunId !== runId ||
      prior.sessionId !== sessionId || prior.workspaceId !== workspaceId || prior.threadId !== session.threadId ||
      prior.turnId !== session.lastTerminalTurnId || prior.runId !== runId || runIdFromTurnId(prior.turnId) !== runId ||
      requestId === session.dispatch?.requestId || turnIdFromRunId(runId, requestId) === prior.turnId))
    throw new Error("The previous Cloud turn changed.");
  const dispatch = session.dispatch;
  if ((explore || (prior && dispatch && isCloudExploreRun(dispatch.runId))) &&
      (dispatch?.runId !== runId || dispatch.owner !== owner || (!prior && dispatch.requestId !== requestId)))
    throw new Error("The Cloud Explore assignment changed.");
  const guard = () => {
    if (!active() || !owner || session.userId !== owner || session.archivedAt)
      throw new Error("Reconnect to the original Cloud account to check delivery.");
  };
  guard();
  if (!prompt || !workspaceId || (first && workspaceId !== first.workspaceId) ||
      (session.activeRunId && session.activeRunId !== runId) ||
      (session.latestRunId && session.latestRunId !== runId)) throw new Error("Cloud destination changed.");
  const context = await client.getSessionWorkspaceContext(sessionId, runId);
  guard();
  const identity = hostedConversationIdentity({
    client, session, binding: { accountId: owner, target: "cloud", generation: 0 }, runId, enabled: true,
  });
  if (!identity.enabled || context.sessionId !== sessionId || context.workspaceId !== workspaceId ||
    context.workspaceStatus !== "active" || !context.repository || context.repository.fullName !== session.repository ||
    (prior && dispatch && context.repository.providerRepoId !== dispatch.destination.repositoryId) ||
    (first && context.repository.id !== first.repositoryId)) throw new Error("The worker destination has changed.");
  const scopeFor = (value: unknown) => hostedConversationScope(identity, value, context);
  const lifecycleClient = hostedLifecycleClient(client, undefined, identity);
  const stop = async (_: unknown, scope: ConversationScope) => {
    guard();
    await interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, scope, identity),
      interruptTurn: request => client.interruptTurn(request) }, scope, () => undefined);
  };
  let step: CloudTurnError["step"] = "resolve the worker model";
  let intentKey = `explicit:${requestId}`;
  const fingerprint = (model?: CloudModel) => JSON.stringify([requestId, prompt, model?.providerId, model?.modelId]);
  if (prior) {
    // Settled records discard prompt text. Bind the receipt to the original follow-up without retaining it.
    const intent = JSON.stringify([owner, sessionId, workspaceId, prior.threadId, runId,
      prior.turnId, prior.runAttemptId, fingerprint(selection)]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(intent));
    guard();
    intentKey = "explicit:follow-up:" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }
  const original = findSubmissionIntent(sessionId, requestId);
  if (original && original.intentKey !== intentKey) throw new Error("The Cloud request changed.");
  if (prior && !original?.accepted && (session.activeRunId || session.waitingForInputTurnId ||
      !["idle", "completed", "failed"].includes(session.status))) throw new Error("The previous Cloud turn changed.");
  const retained = first && session.dispatch && findSubmissionAttempt(sessionId, requestId);
  if (retained) {
    const scope = retained.scope;
    const mismatch = new Error("Could not verify the original Cloud worker request.");
    if (session.dispatch?.owner !== owner || session.dispatch.runId !== runId || session.dispatch.requestId !== requestId ||
        retained.sessionId !== sessionId || retained.clientMessageId !== requestId || (retained.wireBody && !scope) ||
        retained.originalRunId !== runId || retained.intentKey !== intentKey || retained.stopRequested ||
        (scope && (scope.sessionId !== sessionId || scope.runId !== runId ||
          scopeFor(scope).turnId !== turnIdFromRunId(runId, requestId)))) throw mismatch;
    // A reopened worker may lack the original selection. Resolved defaults are not proof of intent.
    if (fingerprint(selection) !== retained.intentFingerprint) {
      if (!scope || selection?.providerId !== undefined || selection?.modelId !== undefined) throw mismatch;
      const id = z.string().min(1).nullable();
      try {
        const [, , providerId, modelId] = z.tuple([z.string(), z.string(), id, id])
          .parse(JSON.parse(retained.intentFingerprint));
        selection = { providerId: providerId ?? undefined, modelId: modelId ?? undefined };
      } catch { throw mismatch; }
      if (fingerprint(selection) !== retained.intentFingerprint) throw mismatch;
    }
  }
  const outcome = await submitConversationMessage({
    sessionId, runId, runScopeGeneration: 0, clientMessageId: requestId,
    intentKey, intentFingerprint: fingerprint(selection), lifecycleClient,
    isInvocationActive: active, isStopPending: () => false,
    onInactiveScopeAfterProviderResolution: () => undefined,
    onReservationCancelled: () => undefined, onAttemptAcquired: () => undefined,
    onReserved: scope => active() && (!prior || (scope.turnId === turnIdFromRunId(runId, requestId) &&
      scope.runAttemptId !== prior.runAttemptId)),
    interruptAcceptedTurn: stop,
    interruptUnconfirmedTurn: async (attempt, scope) => { await stop(attempt, scope); return true; },
    readAdmission: async (id, run, signal) => {
      const saved = await client.getTurnScope({ sessionId: id, runId: RunIdSchema.parse(run) }, signal);
      return saved && scopeFor(saved);
    },
    resolveProviderConfig: async () => {
      const { providerId, modelId } = await client.resolveProviderPreferences(runId, {
        sessionId, providerId: selection?.providerId, modelId: selection?.modelId,
      });
      if (!providerId || !modelId || (selection?.modelId && selection.modelId !== modelId) ||
          (selection?.providerId && selection.providerId !== providerId)) throw new Error("Cloud model unavailable");
      return { id: requestId, prompt, configuration: {
        providerId, modelId, mode: explore ? "plan" as const : "build" as const, productMode: "ask_always" as const,
      }, firstTurnRepository: first };
    },
    reserveScope: async () => {
      guard();
      step = "reserve the worker turn";
      return scopeFor(await client.reserveTurnScope({ sessionId, runId, clientMessageId: requestId }));
    },
    dispatch: async ({ scope, attempt, config }) => {
      guard();
      step = "confirm delivery of the assignment";
      await dispatchHostedConversationSubmission({
        client: hostedSubmissionClient(client, guard), attempt,
        request: hostedChatRequest(config, scope, context),
      });
    },
  });
  if (outcome.status !== "accepted") {
    const status = outcome.status === "unconfirmed" && outcome.message.match(/HTTP [45]\d\d\b/)?.[0];
    throw new CloudTurnError(step, status || undefined);
  }
  if (outcome.scope.sessionId !== sessionId || outcome.scope.runId !== runId)
    throw new Error("Cloud admission returned a different task.");
  return scopeFor(outcome.scope);
}
