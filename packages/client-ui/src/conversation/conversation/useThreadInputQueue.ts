import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  RunAttemptIdSchema,
  ThreadIdSchema,
  TurnIdSchema,
  ThreadInputWorkspaceIdSchema,
  type ThreadInputQueueSnapshot,
  type ThreadInputReceipt,
  type PlatformClient,
} from "@legioncode/sdk";

export type ThreadInputQueueClient = Pick<
  PlatformClient,
  "listThreadInputs" | "updateThreadInput" | "removeThreadInput" |
  "steerQueuedThreadInput" | "startQueuedThreadInput"
>;

/** Host read identity; local callers do not need a hosted Session or Run. */
export interface ThreadInputQueueScope {
  readonly key: string;
  readonly workspaceId: string;
  readonly threadId: string;
}

export interface ThreadInputQueueActiveTarget {
  readonly turnId: string;
  readonly runAttemptId: string;
}

type QueueBinding = {
  readonly scopeKey: string | null;
  readonly client: ThreadInputQueueClient;
};

export function useThreadInputQueue(
  scope: ThreadInputQueueScope | null,
  activeTarget: ThreadInputQueueActiveTarget | null,
  invalidationKey: string,
  client: ThreadInputQueueClient,
  isMutationAllowed?: () => boolean,
) {
  const scopeKey = scope?.key ?? null;
  const threadId = scope?.threadId;
  const workspaceId = scope?.workspaceId;
  const binding = useMemo<QueueBinding>(() => ({ scopeKey, client }), [scopeKey, client]);
  const [snapshotState, setSnapshotState] = useState<{
    binding: QueueBinding;
    value: ThreadInputQueueSnapshot;
  } | null>(null);
  const [errorState, setErrorState] = useState<{
    binding: QueueBinding;
    value: string;
  } | null>(null);
  const bindingRef = useRef<QueueBinding | null>(binding);
  const allowedRef = useRef(isMutationAllowed);
  useLayoutEffect(() => { allowedRef.current = isMutationAllowed; }, [isMutationAllowed]);
  const pendingRead = useRef<AbortController | null>(null);
  const snapshotRef = useRef<{
    binding: QueueBinding;
    value: ThreadInputQueueSnapshot;
  } | null>(null);

  const snapshot =
    snapshotState?.binding === binding ? snapshotState.value : null;
  const error = errorState?.binding === binding ? errorState.value : null;
  const hasPendingItems = Boolean(
    snapshot &&
    snapshot.items.some(
      (item) =>
        item.receipt?.status !== "unconfirmed" &&
        (item.state === "consuming" ||
          (item.state === "pending" &&
            (item.delivery === "steer" || !snapshot.paused))),
    ),
  );

  useLayoutEffect(() => {
    bindingRef.current = binding;
    snapshotRef.current = null;
    return () => {
      if (bindingRef.current !== binding) return;
      bindingRef.current = null;
      pendingRead.current?.abort();
      pendingRead.current = null;
    };
  }, [binding]);

  const refresh = useCallback(async () => {
    if (!threadId || !workspaceId || bindingRef.current !== binding) return null;
    const capturedBinding = binding;
    // Only the list read is replaceable. Mutations keep their own lifetime.
    pendingRead.current?.abort();
    const controller = new AbortController();
    pendingRead.current = controller;
    try {
      const next = await client.listThreadInputs({
        operation: "thread.input.list",
        threadId: ThreadIdSchema.parse(threadId),
        workspaceId: ThreadInputWorkspaceIdSchema.parse(workspaceId),
        ...(snapshotRef.current?.binding === capturedBinding
          ? { knownRevision: snapshotRef.current.value.revision }
          : {}),
      }, { signal: controller.signal });
      if (
        bindingRef.current !== capturedBinding ||
        controller.signal.aborted
      ) {
        return null;
      }
      if (next.threadId !== threadId || next.workspaceId !== workspaceId) {
        throw new Error("This queue belongs to another conversation.");
      }
      const current = snapshotRef.current?.value;
      if (current && next.revision < current.revision) return current;
      // Preserve image previews and live edit state across unchanged reads.
      if (current && current.revision === next.revision &&
          current.activeRunId === next.activeRunId && current.paused === next.paused &&
          current.pauseReason === next.pauseReason &&
          current.latestStarted?.receipt.runId === next.latestStarted?.receipt.runId) {
        setErrorState(null);
        return current;
      }
      const nextState = { binding: capturedBinding, value: next };
      setSnapshotState(nextState);
      snapshotRef.current = nextState;
      setErrorState(null);
      return next;
    } catch (requestError) {
      if (bindingRef.current === capturedBinding && !controller.signal.aborted) {
        setErrorState({
          binding: capturedBinding,
          value:
            requestError instanceof Error
              ? requestError.message
              : "Queued inputs could not be loaded.",
        });
      }
      return null;
    } finally {
      if (pendingRead.current === controller) pendingRead.current = null;
    }
  }, [binding, client, threadId, workspaceId]);

  useEffect(() => {
    if (scopeKey === null) return;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh, scopeKey, invalidationKey]);

  const waitingForStart = !activeTarget && hasPendingItems && !snapshot?.paused;
  const shouldPoll = scopeKey !== null && Boolean(activeTarget || hasPendingItems);
  useEffect(() => {
    if (!shouldPoll) return;
    // Avoid overlapping reads on slow connections while a turn releases its workspace.
    let stopped = false;
    let timer: number | undefined;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      if (!stopped && !document.hidden) timer = window.setTimeout(poll, delay);
    };
    const poll = async () => {
      if (stopped || document.hidden) return;
      if (!pendingRead.current) await refresh();
      schedule(waitingForStart ? 1000 : 5000);
    };
    const refreshOnFocus = () => schedule(0);
    schedule(waitingForStart ? 500 : 5000);
    window.addEventListener("focus", refreshOnFocus);
    window.addEventListener("online", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnFocus);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", refreshOnFocus);
      window.removeEventListener("online", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [shouldPoll, waitingForStart, refresh]);

  const runMutation = useCallback(
    async (
      action: () => Promise<ThreadInputReceipt>,
    ): Promise<ThreadInputReceipt | null> => {
      if (!scope || bindingRef.current !== binding || allowedRef.current?.() === false) return null;
      const capturedBinding = binding;
      try {
        const receipt = await action();
        if (bindingRef.current !== capturedBinding) return null;
        if (receipt.status === "conflict") {
          setErrorState({ binding: capturedBinding, value: receipt.message });
        } else {
          setErrorState(null);
        }
        await refresh();
        return bindingRef.current === capturedBinding ? receipt : null;
      } catch (requestError) {
        if (bindingRef.current === capturedBinding) {
          setErrorState({
            binding: capturedBinding,
            value:
              requestError instanceof Error
                ? requestError.message
                : "Queued input could not be updated.",
          });
        }
        return null;
      }
    },
    [binding, refresh, scope],
  );

  const update = useCallback(
    (itemId: string, expectedVersion: number, text: string,
      configuration?: ThreadInputQueueSnapshot["items"][number]["configuration"]) => {
      if (!scope) return Promise.resolve(null);
      return runMutation(() =>
        client.updateThreadInput({
          operation: "thread.input.update",
          threadId: ThreadIdSchema.parse(scope.threadId),
          workspaceId: ThreadInputWorkspaceIdSchema.parse(scope.workspaceId),
          itemId,
          expectedVersion,
          content: { text },
          ...(configuration ? { configuration } : {}),
        }),
      );
    },
    [client, runMutation, scope],
  );

  const remove = useCallback(
    (itemId: string, expectedVersion: number) => {
      if (!scope) return Promise.resolve(null);
      return runMutation(() =>
        client.removeThreadInput({
          operation: "thread.input.remove",
          threadId: ThreadIdSchema.parse(scope.threadId),
          workspaceId: ThreadInputWorkspaceIdSchema.parse(scope.workspaceId),
          itemId,
          expectedVersion,
        }),
      );
    },
    [client, runMutation, scope],
  );

  const steer = useCallback(
    (itemId: string, expectedVersion: number) => {
      if (!scope || !activeTarget) return Promise.resolve(null);
      return runMutation(() =>
        client.steerQueuedThreadInput({
          operation: "thread.input.steer",
          threadId: ThreadIdSchema.parse(scope.threadId),
          workspaceId: ThreadInputWorkspaceIdSchema.parse(scope.workspaceId),
          itemId,
          expectedVersion,
          expectedTurnId: TurnIdSchema.parse(activeTarget.turnId),
          expectedRunAttemptId: RunAttemptIdSchema.parse(
            activeTarget.runAttemptId,
          ),
        }),
      );
    },
    [activeTarget, client, runMutation, scope],
  );

  const start = useCallback(
    (
      itemId: string,
      expectedVersion: number,
      expectedThreadRevision: number,
    ) => {
      if (!scope) return Promise.resolve(null);
      return runMutation(() =>
        client.startQueuedThreadInput({
          operation: "thread.input.start",
          threadId: ThreadIdSchema.parse(scope.threadId),
          workspaceId: ThreadInputWorkspaceIdSchema.parse(scope.workspaceId),
          itemId,
          expectedVersion,
          expectedThreadRevision,
        }),
      );
    },
    [client, runMutation, scope],
  );

  return { snapshot, error, refresh, update, remove, steer, start };
}
