import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TurnIdSchema,
  type ConversationScope,
  type HostedReceiptProjection,
  createLifecycleProjection,
  followConversationLifecycleProjection,
  mergeLifecycleProjections,
  type ConversationLifecycleContinuationStatus,
  type LifecycleProjection,
  type PlatformClient,
  type TurnId,
} from "@legioncode/sdk";

export type ConversationLifecycleClient = Pick<
  PlatformClient,
  "replayLifecycleEvents" | "followTurnLifecycle"
>;

type ReadScope = { readonly turnId: TurnId; readonly client: ConversationLifecycleClient };
type ProjectionState = ReadScope & { readonly projection: LifecycleProjection };
type ErrorState = ReadScope & { readonly message: string };
type StatusState = ReadScope & { readonly status: ConversationLifecycleContinuationStatus | "stopped" };

/** React delivery only; SDK replay/continuation owns lifecycle ordering and truth. */
export function useConversationTurnLifecycle(
  turnId: string | null | undefined,
  shouldFollow: boolean,
  lifecycleClient: ConversationLifecycleClient,
  hostedScope?: ConversationScope | null,
) {
  const canonicalTurnId = useMemo(() => {
    if (!turnId) return null;
    const parsed = TurnIdSchema.safeParse(turnId.trim());
    return parsed.success ? parsed.data : null;
  }, [turnId]);
  const emptyProjection = useMemo(
    () => canonicalTurnId ? createLifecycleProjection(canonicalTurnId) : null,
    [canonicalTurnId],
  );
  const [projectionState, setProjectionState] = useState<ProjectionState | null>(null);
  const projectionRef = useRef<ProjectionState | null>(null);
  const [revision, setRevision] = useState(0);
  // Invalidate even an A -> B -> A switch without starting a separate receipt read.
  const receiptOwner = useMemo(() => Symbol(), [
    canonicalTurnId, lifecycleClient, shouldFollow, revision, hostedScope?.workspaceId, hostedScope?.sessionId,
    hostedScope?.runId, hostedScope?.threadId, hostedScope?.turnId, hostedScope?.runAttemptId,
  ]);
  const [receipt, setReceipt] = useState<{ owner: symbol; value: HostedReceiptProjection } | null>(null);
  const currentRead = useRef({ turnId: canonicalTurnId, client: lifecycleClient, shouldFollow, hostedScope, receiptOwner });
  currentRead.current = { turnId: canonicalTurnId, client: lifecycleClient, shouldFollow, hostedScope, receiptOwner };
  useEffect(() => setReceipt(null), [receiptOwner]);
  const [errorState, setErrorState] = useState<ErrorState | null>(null);
  const [statusState, setStatusState] = useState<StatusState | null>(null);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const matches = (state: ReadScope | null) =>
    state !== null && state.turnId === canonicalTurnId && state.client === lifecycleClient;
  const readCurrentProjection = useCallback((): LifecycleProjection | null => {
    const selected = currentRead.current;
    const value = projectionRef.current;
    return selected.shouldFollow && selected.turnId === canonicalTurnId && selected.client === lifecycleClient &&
      value?.turnId === canonicalTurnId && value.client === lifecycleClient ? value.projection : null;
  }, [canonicalTurnId, lifecycleClient]);

  useEffect(() => {
    if (!canonicalTurnId || !shouldFollow) return;
    const { hostedScope: selected, receiptOwner: owner } = currentRead.current;
    const controller = new AbortController();
    const scope = { turnId: canonicalTurnId, client: lifecycleClient };
    // This SDK subscription orders events and pins the attempt. Reconcile
    // against prior readers only until this one catches up.
    let lastFromReader: LifecycleProjection | null = null;
    void followConversationLifecycleProjection({
      turnId: canonicalTurnId,
      lifecycleClient,
      signal: controller.signal,
      hostedReceipts: selected ? {
        scope: selected,
        publish(value) {
          if (!controller.signal.aborted && currentRead.current.receiptOwner === owner) {
            setReceipt({ owner, value });
          }
        },
      } : undefined,
      onProjection: (projection) => {
        if (controller.signal.aborted || currentRead.current.turnId !== canonicalTurnId ||
            currentRead.current.client !== lifecycleClient || !currentRead.current.shouldFollow) return;
        const current = projectionRef.current;
        const previous = current?.turnId === canonicalTurnId && current.client === lifecycleClient
          ? current.projection : null;
        if (previous === projection) return;
        const advancing = previous && previous === lastFromReader &&
          !previous.recovery && !projection.recovery && !previous.terminal &&
          projection.lastSequence > previous.lastSequence;
        lastFromReader = projection;
        const next = {
          ...scope,
          projection: previous && !advancing
            ? mergeLifecycleProjections({}, { [canonicalTurnId]: previous }, projection)[canonicalTurnId]!
            : projection,
        };
        if (next.projection === previous) return;
        // Command guards read the same SDK projection before React commits it.
        projectionRef.current = next;
        setProjectionState(next);
      },
      onStatus: (status) => {
        if (controller.signal.aborted) return;
        if (status === "replaying") setErrorState(null);
        setStatusState(status ? { ...scope, status } : null);
      },
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setReceipt(null);
      setErrorState({
        ...scope,
        message: error instanceof Error ? error.message : String(error),
      });
      setStatusState({ ...scope, status: "stopped" });
    });
    return () => controller.abort();
  }, [canonicalTurnId, lifecycleClient, receiptOwner, shouldFollow]);

  return {
    hostedReceipt: receipt?.owner === receiptOwner ? receipt.value : null,
    readCurrentProjection,
    projection: matches(projectionState) ? projectionState!.projection : emptyProjection,
    isReplayReady: matches(projectionState),
    error: matches(errorState) ? errorState!.message : null,
    continuationStatus: matches(statusState) ? statusState!.status : null,
    retry,
  };
}
