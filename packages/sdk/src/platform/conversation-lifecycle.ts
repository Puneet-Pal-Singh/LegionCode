import type { LifecycleEvent, TurnId } from "@repo/platform-protocol";
import {
  applyConversationLifecycleEvent,
  applyConversationLifecycleRecovery,
  createLifecycleProjection,
  type LifecycleProjection,
} from "../workflow/conversation-lifecycle-projection.js";
import {
  createLifecycleOrderingState,
  acceptLifecycleReplayPage,
} from "./lifecycle-ordering.js";
import type { PlatformClient, PlatformClientOperationOptions } from "./types.js";

export type ConversationLifecycleContinuationStatus = Parameters<
  NonNullable<PlatformClientOperationOptions["onLifecycleContinuationStatus"]>
>[0];

export interface ConversationLifecycleProjectionBindings {
  readonly turnId: TurnId;
  readonly lifecycleClient: Pick<
    PlatformClient,
    "replayLifecycleEvents" | "followTurnLifecycle"
  >;
  readonly signal: AbortSignal;
  readonly onProjection: (projection: LifecycleProjection) => void;
  readonly onStatus: (
    status: ConversationLifecycleContinuationStatus | null,
  ) => void;
}

// Ordering and attempt checks still run on every event. During replay only
// the final projection is visible, so append consecutive text in one update.
function createProjectionFold(turnId: TurnId) {
  let projection = createLifecycleProjection(turnId);
  let pending: LifecycleEvent | undefined;
  let text = "";

  function flush() {
    if (pending?.type !== "assistant_message.delta") return;
    projection = applyConversationLifecycleEvent(projection, {
      ...pending,
      payload: { ...pending.payload, delta: text },
    });
    pending = undefined;
    text = "";
  }

  return {
    accept(event: LifecycleEvent, replaying: boolean) {
      if (replaying && event.type === "assistant_message.delta" && typeof event.payload.delta === "string") {
        if (pending?.type === "assistant_message.delta" &&
            (pending.itemId !== event.itemId || pending.payload.phase !== event.payload.phase)) flush();
        text += event.payload.delta;
        pending = event;
        return;
      }
      flush();
      projection = applyConversationLifecycleEvent(projection, event);
    },
    snapshot(recovery?: LifecycleProjection["recovery"]) {
      flush();
      projection = applyConversationLifecycleRecovery(projection, recovery ?? undefined);
      return projection;
    },
  };
}

/** Publish a complete saved snapshot before continuing the same projection live. */
export async function followConversationLifecycleProjection(
  input: ConversationLifecycleProjectionBindings,
): Promise<void> {
  const fold = createProjectionFold(input.turnId);
  const ordering = createLifecycleOrderingState(input.turnId, null);
  let following = false;
  // Both transports replay to the cursor before signalling "following".
  // Fold that snapshot once, without exposing already-resolved approvals or
  // issuing another replay of the same empty tail.
  const operationOptions: PlatformClientOperationOptions = {
    signal: input.signal,
    waitForLifecycleChange: true,
    onLifecycleRecovery: (recovery) => {
      if (input.signal.aborted) return;
      ordering.acceptRecovery(recovery);
      const projection = fold.snapshot(recovery);
      if (following) input.onProjection(projection);
    },
    onLifecycleContinuationStatus: (status) => {
      if (input.signal.aborted) return;
      const projection = fold.snapshot();
      if (status === "following" && !following) {
        following = true;
        input.onProjection(projection);
      }
      if (!projection.terminal) input.onStatus(status);
    },
  };
  for await (const event of input.lifecycleClient.followTurnLifecycle(
    { turnId: input.turnId, afterSequence: null, replayLimit: 1_000 },
    operationOptions,
  )) {
    if (input.signal.aborted) return;
    if (!ordering.accept(event)) continue;
    fold.accept(event, !following);
    if (following) input.onProjection(fold.snapshot());
  }
  if (input.signal.aborted) return;
  const projection = fold.snapshot();
  if (projection.terminal) {
    // Finite readers can end at the saved terminal without a live handoff.
    // Flush once at EOF so a historical approval is never shown in between.
    if (!following) input.onProjection(projection);
    input.onStatus(null);
  }
}

/** Replay historical turns without turning an unsettled old turn into a poller. */
export async function replayConversationLifecycleProjection(input: {
  readonly turnId: TurnId;
  readonly lifecycleClient: Pick<PlatformClient, "replayLifecycleEvents">;
  readonly signal: AbortSignal;
}): Promise<LifecycleProjection | null> {
  const fold = createProjectionFold(input.turnId);
  let afterSequence: number | null = null;
  const ordering = createLifecycleOrderingState(input.turnId, null);
  do {
    const replay = await input.lifecycleClient.replayLifecycleEvents(
      { turnId: input.turnId, afterSequence, limit: 1_000 },
      { signal: input.signal },
    );
    if (input.signal.aborted) return null;
    const page = acceptLifecycleReplayPage(replay, ordering);
    for (const event of page.events) fold.accept(event, true);
    const projection = fold.snapshot(page.recovery);
    afterSequence = page.nextSequence;
    if (projection.terminal) return projection;
  } while (afterSequence !== null);
  return fold.snapshot();
}
