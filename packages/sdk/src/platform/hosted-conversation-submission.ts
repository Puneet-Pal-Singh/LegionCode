import { APP_SERVER_PROTOCOL_VERSION } from "@legioncode/app-server/protocol";
import type { ChatRequestBody, HostedChatSubmissionResult } from "@repo/platform-protocol";
import {
  freezeSubmissionWireBody,
  observeSubmissionAcknowledgement,
  prepareReviewedSubmission,
  type SubmissionAttempt,
} from "./submission-attempt-registry.js";
import type { PlatformClient, PlatformClientOperationOptions } from "./types.js";

type NativeSelection = {
  providerId: string;
  modelId: string;
  credentialId: string;
};

/** Pin the reviewed credential revision, never a later resolution or a stable account ID. */
export function approvedNativeHandoff(
  approval: string | undefined | (NativeSelection & { admissionId: string }),
  reviewed: NativeSelection & { admissionId?: string },
  resolved: NativeSelection,
) {
  const builder = typeof approval === "object" ? approval : undefined;
  const admissionId = typeof approval === "string" ? approval : builder?.admissionId;
  if (!admissionId || reviewed.admissionId !== admissionId ||
      (builder && (builder.providerId !== reviewed.providerId || builder.modelId !== reviewed.modelId ||
        builder.credentialId !== reviewed.credentialId)) ||
      reviewed.providerId !== resolved.providerId || reviewed.modelId !== resolved.modelId ||
      reviewed.credentialId !== resolved.credentialId) {
    throw new Error("The reviewed model or account changed. Review the handoff again.");
  }
  // Send and review pins the builder without resetting its conversation history.
  return { expectedCredentialId: admissionId, ...(!builder ? { handoffContext: "approved_only" as const } : {}) };
}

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
  return awaitSubmissionStep(attempt, async (signal) => {
    if (input.request.reviewAfterBuild && !attempt.wireBody)
      throw new Error("Only a confirmed review can schedule a new reviewed build.");
    const preparation = prepareReviewedSubmission(attempt, input.request);
    const scheduled = preparation && await preparation;
    if (preparation) {
      signal.throwIfAborted();
      if (!attempt.active || attempt.stopRequested) throw new Error("Reviewed submission cancelled.");
    }
    // Only a newly journaled review can reserve review scheduling. A retry
    // reuses the original envelope, even if the composer was reloaded.
    const request = scheduled && !attempt.wireBody && input.request.mode === "build" &&
      input.request.expectedCredentialId && !input.request.handoffContext && !input.request.harnessSelection?.selection
      ? { ...input.request, reviewAfterBuild: true as const } : input.request;
    return await input.client.submitHostedChat(request, {
      signal,
      beforeSendHostedChatEnvelope: (serializedEnvelope) => {
        if (attempt.stopRequested || signal.aborted) {
          throw new Error("Submission stopped before sending.");
        }
        // Never retain a stripped or mismatched approval as the next retry.
        assertReservedSubmissionEnvelope(attempt, attempt.wireBody ?? serializedEnvelope, request);
        const frozenEnvelope = freezeSubmissionWireBody(attempt, serializedEnvelope);
        attempt.dispatched = true;
        return frozenEnvelope;
      },
      onChatSubmissionResponse: (response) => {
        if (!attempt.active) return;
        observeSubmissionAcknowledgement(attempt, response);
        input.onAcknowledgement?.(response);
      },
    });
  });
}

function assertReservedSubmissionEnvelope(
  attempt: SubmissionAttempt,
  frozenEnvelope: string,
  request: ChatRequestBody,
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
    body.handoffContext !== request.handoffContext ||
    body.reviewAfterBuild !== request.reviewAfterBuild ||
    body.expectedCredentialId !== request.expectedCredentialId ||
    (request.handoffContext && !request.expectedCredentialId) ||
    (request.expectedCredentialId && (request.harnessSelection?.selection || (body.harnessSelection as ChatRequestBody["harnessSelection"])?.selection ||
      body.providerId !== request.providerId || body.modelId !== request.modelId)) ||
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
