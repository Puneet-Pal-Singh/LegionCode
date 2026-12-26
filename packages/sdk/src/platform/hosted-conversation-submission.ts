import { APP_SERVER_PROTOCOL_VERSION } from "@legioncode/app-server/protocol";
import type { ChatRequestBody, HostedChatSubmissionResult } from "@repo/platform-protocol";
import {
  freezeSubmissionWireBody,
  observeSubmissionAcknowledgement,
  type SubmissionAttempt,
} from "./submission-attempt-registry.js";
import type { PlatformClient, PlatformClientOperationOptions } from "./types.js";

export interface HostedConversationSubmissionBindings {
  readonly client: Pick<PlatformClient, "submitHostedChat">;
  readonly attempt: SubmissionAttempt;
  readonly request: ChatRequestBody;
  /** Host notifications run only after the existing registry records the ACK. */
  readonly onAcknowledgement?: PlatformClientOperationOptions["onChatSubmissionResponse"];
}

/**
 * Some hosts cannot abort an in-flight IPC call. Stop must still release the
 * local wait. The caller reconciles any already dispatched request separately,
 * and a late result cannot advance an abandoned preparation into dispatch.
 */
export async function awaitSubmissionStep<T>(
  attempt: SubmissionAttempt,
  start: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  attempt.transportAbortController = controller;
  let rejectWait: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { rejectWait = reject; });
  const cancel = () => rejectWait(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (attempt.stopRequested) throw new Error("Submission stopped before sending.");
    return await Promise.race([start(signal), stopped]);
  } finally {
    signal.removeEventListener("abort", cancel);
    if (attempt.transportAbortController === controller) attempt.transportAbortController = null;
  }
}

/**
 * Dispatch through the existing hosted transport and submission registry. The
 * surrounding submitConversationMessage owner still decides admission from the
 * matching ACK or canonical replay, including after ambiguous HTTP delivery.
 */
export async function dispatchHostedConversationSubmission(
  input: HostedConversationSubmissionBindings,
): Promise<HostedChatSubmissionResult> {
  const { attempt } = input;
  return awaitSubmissionStep(attempt, (signal) =>
    input.client.submitHostedChat(input.request, {
      signal,
      beforeSendHostedChatEnvelope: (serializedEnvelope) => {
        if (attempt.stopRequested || signal.aborted) {
          throw new Error("Submission stopped before sending.");
        }
        const frozenEnvelope = freezeSubmissionWireBody(attempt, serializedEnvelope);
        assertReservedSubmissionEnvelope(attempt, frozenEnvelope);
        attempt.dispatched = true;
        return frozenEnvelope;
      },
      onChatSubmissionResponse: (response) => {
        if (!attempt.active) return;
        observeSubmissionAcknowledgement(attempt, response);
        input.onAcknowledgement?.(response);
      },
    }));
}

function assertReservedSubmissionEnvelope(
  attempt: SubmissionAttempt,
  frozenEnvelope: string,
): void {
  let envelope: unknown;
  try {
    envelope = JSON.parse(frozenEnvelope) as unknown;
  } catch {
    throw new Error("Frozen chat submission envelope is invalid.");
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new Error("Frozen chat submission envelope is invalid.");
  }
  const record = envelope as Record<string, unknown>;
  const params = record.params;
  if (
    record.protocolVersion !== APP_SERVER_PROTOCOL_VERSION ||
    record.method !== "turn/submit" ||
    !params || typeof params !== "object" || Array.isArray(params)
  ) {
    throw new Error("Frozen chat submission envelope is invalid.");
  }
  const body = params as Record<string, unknown>;
  const identity = body.identity as Record<string, unknown> | undefined;
  const scope = attempt.scope;
  if (
    !scope ||
    body.sessionId !== attempt.sessionId ||
    body.runId !== scope.runId ||
    body.clientMessageId !== attempt.clientMessageId ||
    identity?.workspaceId !== scope.workspaceId ||
    identity.threadId !== scope.threadId ||
    identity.turnId !== scope.turnId ||
    identity.runAttemptId !== scope.runAttemptId
  ) {
    throw new Error("Frozen chat submission envelope does not match its retained reservation.");
  }
}
