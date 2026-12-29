import { RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema, type LifecycleEvent, type TurnId } from "@repo/platform-protocol";
import { sameConversationScope, type ConversationScope } from "./conversation-scope.js";
import { acceptLifecycleReplayPage, createLifecycleOrderingState } from "./lifecycle-ordering.js";
import { retainSubmissionReplaySequence, type SubmissionAttempt } from "./submission-attempt-registry.js";
import type { PlatformClient } from "./types.js";

const DEFAULT_CANONICAL_EVIDENCE_TIMEOUT_MS = 2_000;

/** Only a verified empty replay permits resending a retained envelope. The
 * normal lifecycle reader continues from the start even when we find evidence. */
export async function reconcileRetainedSubmission(
  lifecycleClient: Pick<PlatformClient, "replayLifecycleEvents">,
  scope: ConversationScope,
  attempt: SubmissionAttempt,
): Promise<boolean> {
  try {
    const turnId = TurnIdSchema.parse(scope.turnId);
    const ordering = createLifecycleOrderingState(turnId, 0, {
      threadId: ThreadIdSchema.parse(scope.threadId),
      runAttemptId: RunAttemptIdSchema.parse(scope.runAttemptId),
    });
    // A valid prefix cannot settle a retained send while a later page is unknown.
    const signal = AbortSignal.timeout(DEFAULT_CANONICAL_EVIDENCE_TIMEOUT_MS);
    let recovered = false;
    for (;;) {
      const replay = await lifecycleClient.replayLifecycleEvents(
        { turnId, afterSequence: ordering.lastSequence, limit: 1_000 },
        { signal },
      );
      signal.throwIfAborted();
      if (replay.recovery && !sameConversationScope(replay.recovery, scope)) {
        throw new Error("Recovery belongs to a different submission.");
      }
      let highWater: number;
      try {
        acceptLifecycleReplayPage(replay, ordering);
      } finally {
        // A later event or cursor can fail after a contiguous prefix was verified.
        highWater = retainSubmissionReplaySequence(attempt, ordering.lastSequence);
      }
      if (replay.recovery) recovered = true;
      if (replay.nextSequence !== null) continue;
      if (ordering.lastSequence < highWater) throw new Error("Replay ended before previously verified history.");
      return ordering.lastSequence > 0 || recovered;
    }
  } catch {
    throw new Error("Could not verify the previous delivery. Your message was kept. Reload the conversation before retrying.");
  }
}

/**
 * A chat HTTP connection is only a submission transport. A failure is
 * accepted only when replay proves the exact reserved thread, turn and attempt.
 */
export async function hasCanonicalLifecycleEvidence(
  lifecycleClient: Pick<PlatformClient, "followTurnLifecycle">,
  scope: ConversationScope,
  timeoutMs = DEFAULT_CANONICAL_EVIDENCE_TIMEOUT_MS,
): Promise<boolean> {
  const abortController = new AbortController();
  let timeoutResolver: (() => void) | null = null;
  const timeoutPromise = new Promise<null>((resolve) => {
    timeoutResolver = () => resolve(null);
  });
  const timeoutId = globalThis.setTimeout(() => {
    abortController.abort("Canonical lifecycle evidence timed out.");
    timeoutResolver?.();
  }, timeoutMs);
  let iterator: AsyncIterator<LifecycleEvent> | null = null;

  try {
    const stream = lifecycleClient.followTurnLifecycle(
      { turnId: scope.turnId as TurnId },
      {
        signal: abortController.signal,
        expectedLifecycleAttempt: {
          threadId: ThreadIdSchema.parse(scope.threadId),
          runAttemptId: RunAttemptIdSchema.parse(scope.runAttemptId),
        },
      },
    );
    iterator = stream[Symbol.asyncIterator]();
    while (true) {
      const next = await Promise.race([iterator.next(), timeoutPromise]);
      if (next === null || next.done) return false;
      if (
        next.value.threadId === scope.threadId &&
        next.value.turnId === scope.turnId &&
        next.value.runAttemptId === scope.runAttemptId
      ) {
        return true;
      }
    }
  } catch {
    return false;
  } finally {
    globalThis.clearTimeout(timeoutId);
    abortController.abort("Canonical lifecycle evidence check settled.");
    if (iterator?.return) {
      void Promise.resolve(iterator.return()).catch(() => undefined);
    }
  }
}
