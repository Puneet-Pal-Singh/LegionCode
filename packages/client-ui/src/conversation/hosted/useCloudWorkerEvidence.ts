import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import {
  ConversationScopeHttpError,
  PlatformClientOperationError,
  createLifecycleOrderingState,
  interruptAndAwaitTerminal,
  isRetryableLifecycleTransportError,
  replayLifecycleEventsWithRetry,
  sameConversationScope,
  type AppServerClient,
} from "@legioncode/sdk";
import { acceptLifecycleReplayPage } from "@legioncode/sdk/platform/lifecycle-ordering";
import { ProtocolTimestampSchema, type HostedSession } from "@repo/platform-protocol";
import { pausedWorkerLabel } from "./cloudDispatch.js";
import { CloudWorkerActivity } from "./cloudWorkerActivity.js";
import { readWorkerScope, workerLifecycle, type WorkerBinding, type WorkerScope } from "./cloudWorkerScope.js";

export interface WorkerResult {
  turn: string; outcome: string; answer?: string; issue: string | null;
}

interface Evidence {
  result?: WorkerResult;
  phase: string;
  latest: string;
  history: readonly string[];
  browser: readonly string[];
  command: string | null;
  issue: string | null;
  updatedAt: string;
  error: string | null;
  stop: (() => Promise<void>) | null;
}

// Only initial reads can wait for admission. Stop always rechecks once
// and fails closed if the attempt is no longer available.
async function admission(client: AppServerClient, worker: WorkerBinding, signal: AbortSignal,
  waiting: (missing: boolean) => void) {
  let delay = 500;
  while (true) {
    signal.throwIfAborted();
    try {
      const scope = await readWorkerScope(client, worker, signal);
      if (scope) return scope;
      waiting(true);
    } catch (error) {
      signal.throwIfAborted();
      const retry = error instanceof ConversationScopeHttpError
        ? error.retryable && error.status !== 401 && error.status !== 403 && error.code !== "TURN_ADMISSION_RECOVERY_REQUIRED"
        : isRetryableLifecycleTransportError(error) || error instanceof TypeError ||
          (error instanceof Error && (error.name === "TimeoutError" || error.name === "NetworkError"));
      if (!retry) throw error;
      waiting(false);
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
    delay = Math.min(delay * 2, 30_000);
  }
}

function monitor(client: AppServerClient, worker: WorkerBinding, settled: boolean,
  publish: (value: Evidence) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const activity = new CloudWorkerActivity();
  const following = new AbortController();
  let scope: WorkerScope | null = null;
  let cursor = 0;
  let recovery = false;
  let stopping = false;
  let canStop = false;
  let lastPhase: string | undefined;
  let lastError: string | null = null;
  let lastStop = false;

  function dispose() {
    controller.abort();
    following.abort();
  }

  function show(error: string | null = null, phase?: string) {
    if (signal.aborted) return;
    const view = activity.snapshot();
    const display = activity.terminal ?? (stopping ? "Stopping" : phase ?? view.phase);
    const enabled = canStop && !stopping && !activity.terminal;
    // The tray consumes phase, settlement and Stop, never streaming deltas.
    if (!activity.terminal && lastPhase === display && lastError === error && lastStop === enabled) return;
    lastPhase = display;
    lastError = error;
    lastStop = enabled;
    publish({
      ...view,
      result: activity.terminal && scope ? { turn: scope.turnId, outcome: activity.terminal,
        answer: view.answer, issue: view.issue } : undefined,
      phase: display,
      error,
      stop: enabled ? stop : null,
    });
  }

  async function stop() {
    if (activity.terminal) return;
    if (!scope || !canStop || stopping || signal.aborted) throw new Error("Worker is no longer active.");
    stopping = true;
    show();
    try {
      const current = await readWorkerScope(client, worker, signal);
      signal.throwIfAborted();
      if (activity.terminal) return;
      if (!current || !sameConversationScope(current, scope) || !canStop) {
        canStop = false;
        throw new Error("Worker attempt changed.");
      }
      // Hand the validated cursor to settlement. The tray refreshes once
      // after success or rejection and owns the next evidence subscription.
      following.abort();
      canStop = false;
      const lifecycle = workerLifecycle(client, current, worker.userId);
      const afterSequence = cursor;
      await interruptAndAwaitTerminal({
        interruptTurn: request => client.interruptTurn(request),
        followTurnLifecycle: (request, options) => lifecycle.followTurnLifecycle({ ...request, afterSequence, replayLimit: 128 }, {
          ...options,
          signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
          waitForLifecycleChange: true,
        }),
      }, current, () => { canStop = false; });
    } catch (error) {
      if (!activity.terminal) throw error;
    }
  }

  async function read() {
    try {
      const reconnect = () => show("Could not read worker activity.", "Reconnecting");
      scope = await admission(client, worker, signal, missing =>
        missing ? show(null, "Preparing") : reconnect());
      signal.throwIfAborted();
      const lifecycle = workerLifecycle(client, scope, worker.userId);
      // Bound duplicate tracking during history replay to a validated page.
      while (!signal.aborted) {
        const order = createLifecycleOrderingState(scope.turnId, cursor, scope);
        const page = acceptLifecycleReplayPage(await replayLifecycleEventsWithRetry({
          replay: lifecycle.replayLifecycleEvents,
          options: { signal, onLifecycleContinuationStatus: reconnect },
        }, { turnId: scope.turnId, afterSequence: cursor, limit: 128 }), order);
        if (signal.aborted) return;
        for (const event of page.events) activity.accept(event);
        cursor = order.lastSequence;
        recovery ||= !!page.recovery;
        if (activity.terminal) return show();
        if (page.nextSequence === null) break;
      }
      if (recovery) return show("Worker recovery required.", "Recovery required");
      if (settled) return show("Terminal activity is unavailable.", "Unavailable");

      // Let the SDK hold the live tail and own transport retry. Re-enable
      // Stop only after it has drained replay for this exact attempt.
      const tail = following.signal;
      const events = lifecycle.followTurnLifecycle({ turnId: scope.turnId, afterSequence: cursor, replayLimit: 128 }, {
        signal: tail, expectedLifecycleAttempt: scope, waitForLifecycleChange: true,
        onLifecycleRecovery() {
          if (tail.aborted) return;
          recovery = true;
          canStop = false;
          show("Worker recovery required.", "Recovery required");
        },
        onLifecycleContinuationStatus(status) {
          if (tail.aborted || recovery || activity.terminal) return;
          canStop = status === "following" && !!worker.activeRunId && typeof client.interruptTurn === "function";
          if (status === "reconnecting") show("Could not read worker activity.", "Reconnecting");
          if (status === "following") show(canStop ? null : "Stopping is unavailable on this client.");
        },
      });
      for await (const event of events) {
        if (tail.aborted) return;
        activity.accept(event);
        cursor = event.sequence;
        if (activity.terminal) return show();
        if (!recovery) show();
      }
    } catch (error) {
      if (following.signal.aborted) return;
      canStop = false;
      if (recovery) return show("Worker recovery required.", "Recovery required");
      if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") {
        show("Worker admission needs recovery.", "Recovery required");
        return;
      }
      if (error instanceof PlatformClientOperationError && error.code === "capability_unsupported") {
        show("Worker activity is unavailable on this client.", "Unavailable");
        return;
      }
      show("Could not read worker activity.", "Unavailable");
    }
  }

  void read();
  return dispose;
}

export function savedWorkerPhase(session: HostedSession) {
  if (session.waitingForInputTurnId) return "Waiting for input";
  switch (session.status) {
    case "completed": return "Completed";
    case "failed": return "Failed";
    case "waiting_for_approval": return "Waiting for approval";
    case "paused": return pausedWorkerLabel(session);
    case "running": return "Working";
    case "idle": return !session.threadId && !session.lastTerminalTurnId ? "Awaiting assignment" : "Idle";
  }
}

export function useCloudWorkerEvidence(client: AppServerClient, session: HostedSession): Evidence & { refresh: () => void } {
  const { id, userId, workspaceId, threadId, activeRunId, latestRunId, status, archivedAt } = session;
  const settled = status === "completed" || status === "failed" || !activeRunId;
  const terminalId = session.lastTerminalTurnId;
  const requestId = session.dispatch?.requestId;
  const runId = session.dispatch?.runId;
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  // Fresh host objects and timestamps must not restart the same long poll.
  const owner = useMemo(() => ({
    client, revision, settled, archivedAt, terminalId, requestId, runId,
    worker: { id, userId, workspaceId, threadId, activeRunId, latestRunId },
  }), [client, revision, settled, archivedAt, terminalId, requestId, runId, id, userId, workspaceId, threadId, activeRunId, latestRunId]);
  const [result, setResult] = useState<{ owner: typeof owner; value: Evidence } | null>(null);
  const missing = typeof client.getTurnScope !== "function" || typeof client.replayLifecycleEvents !== "function";
  const ready = !missing && !archivedAt && workspaceId && threadId && (activeRunId ?? latestRunId);
  useLayoutEffect(() => {
    if (!ready) return;
    return monitor(owner.client, owner.worker, owner.settled, value => setResult({ owner, value }));
  }, [owner, ready]);

  const fallback = savedWorkerPhase(session);
  const value = result?.owner === owner ? result.value : null;
  const useSessionPhase = !value || (settled && value.error && value.phase !== "Recovery required") ||
    (value.phase === "Queued" && !value.history.length && (status === "paused" || status === "waiting_for_approval"));
  return {
    result: value?.result,
    phase: useSessionPhase ? fallback : value.phase,
    latest: value?.latest ?? (fallback === "Awaiting assignment" ? "Open the chat to verify delivery or recover the assignment." : "Waiting for worker activity"),
    history: value?.history ?? [],
    browser: value?.browser ?? [],
    command: value?.command ?? null,
    issue: value?.issue ?? null,
    updatedAt: value?.updatedAt || ProtocolTimestampSchema.safeParse(session.updatedAt).data || "",
    error: missing ? "Worker activity is unavailable on this client." : value?.error ?? null,
    stop: value?.stop ?? null,
    refresh,
  };
}
