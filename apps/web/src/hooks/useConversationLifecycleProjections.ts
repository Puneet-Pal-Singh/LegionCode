import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TurnIdSchema } from "@legioncode/sdk";
import type { ConversationScope, ConversationTurn, PlatformClient, TurnId } from "@legioncode/sdk";
import { useAuthenticatedConversationLifecycleClient } from "./useAuthenticatedConversationLifecycleClient";
import { useAuth } from "../contexts/AuthContext";
import {
  replayConversationLifecycleProjection,
  settledTurnCache,
  type LifecycleProjection,
} from "@legioncode/sdk";

// The current turn is excluded from the historical reader below. Reuse its
// immutable workflow for display only while a fresh, authorized replay loads.
// Mutations, recovery and live controls still use the current reader.
export function useSettledTurnPreview(
  turns: readonly ConversationTurn[],
  scope: ConversationScope | null | undefined,
  projection: LifecycleProjection | null,
  restoring: boolean,
): LifecycleProjection | null {
  const { user, isAuthenticated } = useAuth();
  const sessionId = scope?.sessionId;
  const cache = useMemo(() => user && isAuthenticated && sessionId
    ? settledTurnCache(user, JSON.stringify([user.id, sessionId])) : null, [user, isAuthenticated, sessionId]);
  useEffect(() => {
    if (projection?.terminal && scope && projection.turnId === scope.turnId &&
        projection.runtimeAttempt?.threadId === scope.threadId &&
        projection.runtimeAttempt.runAttemptId === scope.runAttemptId) cache?.remember(projection);
  }, [cache, projection, scope]);
  return useMemo(() => {
    if (!restoring || !scope || !projection || projection.turnId !== scope.turnId ||
        !turns.some(turn => turn.turnId === projection.turnId)) return projection;
    const saved = cache?.read(projection.turnId);
    return saved?.runtimeAttempt?.threadId === scope.threadId &&
      saved.runtimeAttempt.runAttemptId === scope.runAttemptId ? saved : projection;
  }, [cache, projection, restoring, scope, turns]);
}

const REPLAY_CONCURRENCY = 3;
type ProjectionMap = Readonly<Record<string, LifecycleProjection>>;
const EMPTY_PROJECTIONS: ProjectionMap = Object.freeze({});

interface ConversationLifecycleProjectionState {
  readonly scope: HistoricalReadScope;
  readonly projections: ProjectionMap;
  readonly complete: boolean;
}

interface HistoricalReadScope {
  readonly client: Pick<PlatformClient, "replayLifecycleEvents">;
  readonly turnIdsKey: string;
}

export interface ConversationLifecycleProjections {
  readonly projections: ProjectionMap;
  readonly isLoading: boolean;
}

/**
 * Replays settled transcript turns from canonical lifecycle storage.
 *
 * The active turn is followed by useActiveTurnProjection; this hook only
 * restores historical turns, preventing a second live poller for the same
 * turn while still making refresh reproduce the original workflow.
 */
export function useConversationLifecycleProjections(
  turns: readonly ConversationTurn[],
  activeTurnId: string | null | undefined,
  injectedClient?: Pick<PlatformClient, "replayLifecycleEvents">,
  sessionId?: string,
): ConversationLifecycleProjections {
  const { user } = useAuth();
  // The authenticated client changes when the account changes. A refreshed
  // profile object for that same account must not restart the replay loop.
  const account = useRef(user);
  useLayoutEffect(() => { account.current = user; }, [user]);
  const { client, hasAuthenticatedOwner } = useAuthenticatedConversationLifecycleClient(injectedClient);
  const turnIdsKey = useMemo(() => [...new Set(turns.flatMap((turn) => {
    const parsed = TurnIdSchema.safeParse(turn.turnId);
    return parsed.success && parsed.data !== activeTurnId ? [parsed.data] : [];
  }))].join("\u0000"), [activeTurnId, turns]);
  const ownedReadScope = useMemo<HistoricalReadScope>(
    () => Object.freeze({ client, turnIdsKey }),
    [client, turnIdsKey],
  );
  const [state, setState] =
    useState<ConversationLifecycleProjectionState | null>(null);
  const previous = useRef<ConversationLifecycleProjectionState | null>(null);

  useEffect(() => {
    if (!hasAuthenticatedOwner || !turnIdsKey) {
      previous.current = null;
      return;
    }
    const abortController = new AbortController();
    const owner = account.current;
    const completed = owner && sessionId && !injectedClient
      ? settledTurnCache(owner, JSON.stringify([owner.id, sessionId])) : null;
    const ids = turnIdsKey.split("\u0000").map((id) => TurnIdSchema.parse(id)).reverse();
    // Reuse only immutable terminal snapshots still in this account's transcript.
    const retained = previous.current?.scope.client === client ? previous.current.projections : {};
    const projections: Record<string, LifecycleProjection> = {};
    const pending = ids.filter((id) => {
      const saved = retained[id] ?? completed?.read(id);
      if (!saved?.terminal) return true;
      projections[id] = saved;
      return false;
    });
    const publish = (complete: boolean) => {
      const next = { scope: ownedReadScope, projections: { ...projections }, complete };
      previous.current = next;
      setState(next);
    };
    void (async () => {
      if (pending.length !== ids.length) publish(pending.length === 0);
      for (let i = 0; i < pending.length; i += REPLAY_CONCURRENCY) {
        const batch = pending.slice(i, i + REPLAY_CONCURRENCY);
        const replayed = await Promise.all(batch.map((id) => replaySettledTurn(client, id, abortController)));
        if (abortController.signal.aborted) return;
        for (const projection of replayed) {
          if (!projection) continue;
          completed?.remember(projection);
          projections[projection.turnId] = projection;
        }
        publish(i + batch.length === pending.length);
      }
    })();
    return () => abortController.abort();
  }, [client, hasAuthenticatedOwner, ownedReadScope, turnIdsKey, sessionId, injectedClient]);

  // Before cleanup runs, an old completion can only write its captured scope.
  // Identical turn IDs never make another account's historical state visible.
  const isCurrent = hasAuthenticatedOwner && state?.scope === ownedReadScope;
  return {
    projections: isCurrent ? state.projections : EMPTY_PROJECTIONS,
    isLoading: hasAuthenticatedOwner && Boolean(turnIdsKey) && (!isCurrent || !state.complete),
  };
}

async function replaySettledTurn(
  client: Pick<PlatformClient, "replayLifecycleEvents">,
  turnId: TurnId,
  abortController: AbortController,
): Promise<LifecycleProjection | null> {
  try {
    return await replayConversationLifecycleProjection({
      turnId,
      lifecycleClient: client,
      signal: abortController.signal,
    });
  } catch (error) {
    // The transcript remains usable if an old lifecycle is unavailable.
    // Current-turn failures are surfaced by useActiveTurnProjection.
    if (!abortController.signal.aborted) {
      console.warn(
        `[workflow/replay] Historical lifecycle unavailable for turn ${turnId}`,
        error,
      );
    }
    return null;
  }
}
