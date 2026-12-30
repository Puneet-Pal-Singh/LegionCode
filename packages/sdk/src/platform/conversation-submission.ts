import { isNativeCredentialRefusal } from "./app-server-client.js";
import { PlatformClientOperationError } from "./errors.js";
import { awaitSubmissionStep } from "./hosted-conversation-submission.js";
import { ConversationScopeHttpError } from "./conversation-scope-error.js";
import { sameConversationScope, type ConversationScope } from "./conversation-scope.js";
import {
  acquireSubmissionAttempt,
  finishSubmissionAttempt,
  retainSubmissionReservation,
  type SubmissionAttempt,
  type SubmissionOutcome,
} from "./submission-attempt-registry.js";
import { hasCanonicalLifecycleEvidence, reconcileRetainedSubmission } from "./submission-evidence.js";
import type { PlatformClient } from "./types.js";

/** The captured configuration and actual reservation handed to dispatch. */
export interface ConversationSubmissionDispatch<TConfig> {
  readonly config: TConfig;
  readonly scope: ConversationScope;
  readonly clientMessageId: string;
  readonly attempt: SubmissionAttempt;
}

/**
 * Existing non-React submission seams. React state, DOM events, the request
 * builder, network dispatch and Stop observation stay with the host.
 */
export interface ConversationSubmissionBindings<TConfig> {
  readonly sessionId: string;
  readonly runId: string;
  readonly runScopeGeneration: number;
  readonly clientMessageId?: string;
  readonly intentKey: string;
  readonly intentFingerprint: string;
  readonly lifecycleClient: Pick<PlatformClient, "followTurnLifecycle" | "replayLifecycleEvents">;
  /** Read the admitted scope only. A reservation by itself is never a receipt. */
  readonly readAdmission: (sessionId: string, runId: string, signal: AbortSignal) => Promise<ConversationScope | null>;
  /** Resolve and capture the selected provider/configuration once. */
  readonly resolveProviderConfig: () => Promise<TConfig | null>;
  /** Bind the one active submission, optimistic identity and Stop target. */
  readonly onAttemptAcquired: (attempt: SubmissionAttempt) => void;
  /** Reuse attempt.scope or reserve the original run/CID canonical scope. */
  readonly reserveScope: (
    attempt: SubmissionAttempt,
  ) => Promise<ConversationScope>;
  /** Present and bind the retained reservation synchronously before dispatch. */
  readonly onReserved: (scope: ConversationScope) => boolean;
  /** True while a Stop requested for this exact run scope still applies. */
  readonly isStopPending: () => boolean;
  /** True while the invoking conversation scope still owns this submission. */
  readonly isInvocationActive: () => boolean;
  /** Existing diagnostic for a scope lost after provider resolution. */
  readonly onInactiveScopeAfterProviderResolution: () => void;
  /** Build and dispatch with the captured configuration and actual scope. */
  readonly dispatch: (
    submission: ConversationSubmissionDispatch<TConfig>,
  ) => Promise<void>;
  /** Observe an accepted turn's Stop through the host's interrupt helper. */
  readonly interruptAcceptedTurn: (
    attempt: SubmissionAttempt,
    scope: ConversationScope,
  ) => Promise<void>;
  /**
   * Observe an unconfirmed admission's Stop through the host's interrupt
   * helper. Resolves true only when the exact terminal settlement was seen.
   */
  readonly interruptUnconfirmedTurn: (
    attempt: SubmissionAttempt,
    scope: ConversationScope,
  ) => Promise<boolean>;
  /** Clear the presented reservation after cancellation or definitive refusal. */
  readonly onReservationCancelled: (
    attempt: SubmissionAttempt,
    scope: ConversationScope,
  ) => void;
}

/**
 * The existing submission sequence moved out of `useChatCore`. It keeps one
 * attempt per session/intent/client message/generation, the retained
 * reservation and frozen retry identity, and settles the registry once.
 */
export async function submitConversationMessage<TConfig>(
  input: ConversationSubmissionBindings<TConfig>,
): Promise<SubmissionOutcome> {
  const acquired = acquireSubmissionAttempt({
    sessionId: input.sessionId,
    runId: input.runId,
    runScopeGeneration: input.runScopeGeneration,
    clientMessageId: input.clientMessageId,
    intentKey: input.intentKey,
    intentFingerprint: input.intentFingerprint,
  });
  if (!acquired) {
    return {
      status: "unconfirmed",
      message:
        "This submission is already in flight or its client identity belongs to a different intent.",
    };
  }
  if (acquired.previousOutcome) return acquired.previousOutcome;
  const attempt = acquired.attempt;
  try {
    input.onAttemptAcquired(attempt);
    const providerConfig = await awaitSubmissionStep(attempt, input.resolveProviderConfig);
    if (!providerConfig) {
      if (!input.isInvocationActive()) {
        finishSubmissionAttempt(attempt, { status: "inactive" });
        return { status: "inactive" };
      }
      throw new Error(
        "The selected provider configuration is unavailable. Reconnect the provider or choose another model, then try again.",
      );
    }
    if (input.isStopPending()) {
      const outcome = cancelledBeforeDispatch(attempt);
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }
    if (!input.isInvocationActive()) {
      input.onInactiveScopeAfterProviderResolution();
      const outcome: SubmissionOutcome = { status: "inactive" };
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }

    const requestScope = attempt.scope ?? await awaitSubmissionStep(attempt, () => input.reserveScope(attempt));
    if (requestScope.sessionId !== attempt.sessionId || requestScope.runId !== attempt.originalRunId) {
      throw new Error("The turn reservation belongs to another conversation.");
    }
    retainSubmissionReservation(attempt, requestScope);
    if (
      !input.isInvocationActive() ||
      !input.onReserved(requestScope) ||
      !input.isInvocationActive()
    ) {
      const outcome: SubmissionOutcome = {
        status: "inactive",
        scope: requestScope,
      };
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }
    // Prompt persistence can precede lifecycle sequence one. This authenticated
    // read closes the gap when the submission response never reached the client.
    const hasSavedAdmission = async () => {
      try {
        const saved = await input.readAdmission(
          requestScope.sessionId, requestScope.runId, AbortSignal.timeout(3_000),
        );
        return sameConversationScope(requestScope, saved);
      } catch (error) {
        if (error instanceof ConversationScopeHttpError && error.status === 409 &&
            error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") return false;
        throw new Error("Could not verify the previous delivery. Refresh saved status before retrying.");
      }
    };
    const alreadyAccepted = attempt.hadPriorDispatch &&
      (await reconcileRetainedSubmission(input.lifecycleClient, requestScope) ||
        await hasSavedAdmission());
    if (!alreadyAccepted && !input.isInvocationActive()) {
      const outcome: SubmissionOutcome = { status: "inactive", scope: requestScope };
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }
    if (!alreadyAccepted && (attempt.stopRequested || input.isStopPending())) {
      const outcome = cancelledBeforeDispatch(attempt, requestScope);
      finishSubmissionAttempt(attempt, outcome);
      input.onReservationCancelled(attempt, requestScope);
      return outcome;
    }

    let credentialRejected = false;
    try {
      if (!alreadyAccepted) {
        await input.dispatch({
          config: providerConfig,
          scope: requestScope,
          clientMessageId: attempt.clientMessageId,
          attempt,
        });
      }
    } catch (transportError) {
      // A refusal on retry cannot rule out admission of the original request.
      const refused = isNativeCredentialRefusal(transportError) ||
        (transportError instanceof PlatformClientOperationError &&
          transportError.code === "NATIVE_CREDENTIAL_CONFLICT" &&
          transportError.statusCode === 409 && !transportError.retryable);
      credentialRejected = !attempt.hadPriorDispatch && attempt.dispatched &&
        attempt.responseStatus === 409 && !attempt.responseTupleMatches && refused;
      attempt.transportError ??=
        transportError instanceof Error
          ? transportError.message
          : String(transportError);
    }
    if (attempt.stopRequested && !attempt.dispatched && !attempt.hadPriorDispatch) {
      const outcome = cancelledBeforeDispatch(attempt, requestScope);
      finishSubmissionAttempt(attempt, outcome);
      input.onReservationCancelled(attempt, requestScope);
      return outcome;
    }
    const positivelyAcknowledged =
      attempt.responseStatus !== null &&
      attempt.responseStatus >= 200 &&
      attempt.responseStatus < 300 &&
      attempt.responseTupleMatches;
    const canonicalTurnAccepted =
      alreadyAccepted ||
      positivelyAcknowledged ||
      (await hasCanonicalLifecycleEvidence(
        input.lifecycleClient,
        requestScope,
      )) ||
      (attempt.dispatched && await hasSavedAdmission().catch(() => false));
    if (attempt.stopRequested && canonicalTurnAccepted) {
      // A failed Stop does not undo a confirmed submission or permit a resend.
      let stopUnconfirmed = false;
      try {
        await input.interruptAcceptedTurn(attempt, requestScope);
      } catch {
        stopUnconfirmed = true;
      }
      const outcome: SubmissionOutcome = {
        status: "cancelled",
        admission: "accepted",
        ...(stopUnconfirmed ? { stopUnconfirmed } : {}),
        scope: requestScope,
      };
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }
    if (!canonicalTurnAccepted) {
      if (credentialRejected) {
        const outcome: SubmissionOutcome = {
          status: "cancelled", admission: "credential-rejected", scope: requestScope,
        };
        finishSubmissionAttempt(attempt, outcome);
        input.onReservationCancelled(attempt, requestScope);
        return outcome;
      }
      const message =
        attempt.transportError ??
        (attempt.responseStatus === null
          ? "The chat request ended without a bound admission acknowledgement. Retry this same intent manually."
          : `Chat admission could not be confirmed (HTTP ${attempt.responseStatus}). Retry this same intent manually.`);
      if (attempt.stopRequested && attempt.dispatched) {
        const interrupted = await input.interruptUnconfirmedTurn(
          attempt,
          requestScope,
        );
        if (interrupted) {
          const outcome: SubmissionOutcome = {
            status: "cancelled",
            admission: "accepted",
            scope: requestScope,
          };
          finishSubmissionAttempt(attempt, outcome);
          return outcome;
        }
      }
      const outcome: SubmissionOutcome = attempt.stopRequested
        ? {
            status: "cancelled",
            admission: "unconfirmed",
            scope: requestScope,
          }
        : { status: "unconfirmed", scope: requestScope, message };
      finishSubmissionAttempt(attempt, outcome);
      return outcome;
    }
    const outcome: SubmissionOutcome = {
      status: "accepted",
      scope: requestScope,
    };
    finishSubmissionAttempt(attempt, outcome);
    return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outcome: SubmissionOutcome = {
      status: attempt.stopRequested ? "cancelled" : "unconfirmed",
      ...(attempt.stopRequested
        ? {
            admission:
              attempt.dispatched || attempt.hadPriorDispatch
                ? ("unconfirmed" as const)
                : ("not-dispatched" as const),
          }
        : {}),
      ...(attempt.scope ? { scope: attempt.scope } : {}),
      ...(attempt.stopRequested ? {} : { message }),
    } as SubmissionOutcome;
    finishSubmissionAttempt(attempt, outcome);
    return outcome;
  }
}

function cancelledBeforeDispatch(
  attempt: SubmissionAttempt,
  scope?: ConversationScope,
): SubmissionOutcome {
  return {
    status: "cancelled",
    admission: attempt.hadPriorDispatch ? "unconfirmed" : "not-dispatched",
    ...(scope ? { scope } : {}),
  };
}
