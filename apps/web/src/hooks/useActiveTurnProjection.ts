import { useMemo } from "react";
import { TurnIdSchema } from "@legioncode/sdk";
import { useTurnLifecycleProjection } from "./useTurnLifecycleProjection.js";
import type { ConversationScope, HostedReceiptProjection, LifecycleProjection } from "@legioncode/sdk";

export interface ActiveTurnProjection {
  readonly readCurrentProjection: () => LifecycleProjection | null;
  readonly turnId: string | null;
  readonly projection: LifecycleProjection | null;
  readonly hostedReceipt?: HostedReceiptProjection | null;
  readonly hasCanonicalTurn: boolean;
  readonly hasReplay: boolean;
  readonly isReplayReady: boolean;
  readonly isActive: boolean;
  readonly isTerminal: boolean;
  readonly isTransportPending: boolean;
  readonly continuationStatus:
    | "replaying"
    | "following"
    | "reconnecting"
    | "stopped"
    | null;
  readonly continuationError: string | null;
  readonly retryContinuation: () => void;
}

export function deriveCanonicalRunLoading(
  activeTurn: ActiveTurnProjection,
  transportPending: boolean,
): boolean {
  return activeTurn.hasCanonicalTurn
    ? !activeTurn.isTerminal
    : transportPending;
}

export function resolveActiveProjectionTurnId(input: {
  activeTurnId: string | null | undefined;
  serverTurnId: string | null;
  isSubmitting: boolean;
}): string | null {
  if (input.activeTurnId) {
    return input.activeTurnId;
  }
  return input.isSubmitting ? null : input.serverTurnId;
}

export function useActiveTurnProjection(input: {
  turnId: string | null | undefined;
  transportLoading: boolean;
  hostedScope?: ConversationScope | null;
  locallyReserved?: boolean;
  enabled?: boolean;
}): ActiveTurnProjection {
  const normalizedTurnId = input.turnId?.trim() || null;
  const parsedTurnId = normalizedTurnId
    ? TurnIdSchema.safeParse(normalizedTurnId)
    : null;
  const turnId = parsedTurnId?.success ? parsedTurnId.data : null;
  const { projection, hostedReceipt, readCurrentProjection, isReplayReady: initialReplayComplete, error, continuationStatus, retry } =
    useTurnLifecycleProjection(
      turnId,
      Boolean(turnId) && input.enabled !== false,
      undefined,
      input.hostedScope,
    );

  return useMemo(() => {
    const hasReplay = (projection?.lastSequence ?? 0) > 0;
    const isTerminal = Boolean(projection?.terminal);
    // The projection is published after the initial replay completes, even
    // when the replay contains no events. Keep this readiness across follow
    // reconnects and stops for the same turn.
    const isReplayReady = hasReplay || Boolean(initialReplayComplete);
    return {
      readCurrentProjection,
      turnId,
      projection,
      hostedReceipt,
      hasCanonicalTurn: Boolean(turnId),
      hasReplay,
      isReplayReady,
      isActive: isReplayReady && !isTerminal,
      isTerminal,
      // A fresh reservation can be stopped while waiting for its first replay.
      // Restoring an existing turn ID alone says nothing about whether it's live.
      isTransportPending: !isReplayReady && (input.transportLoading || Boolean(turnId && input.locallyReserved)),
      continuationStatus,
      continuationError: error,
      retryContinuation: retry,
    };
  }, [
    continuationStatus,
    error,
    initialReplayComplete,
    hostedReceipt,
    input.transportLoading,
    input.locallyReserved,
    projection,
    readCurrentProjection,
    retry,
    turnId,
  ]);
}
