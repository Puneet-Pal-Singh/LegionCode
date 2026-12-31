import { usePublishWorkerStop } from "../workflow/LinkedWorkerStop.js";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import {
  ConversationScopeHttpError,
  PlatformClientOperationError,
  createLifecycleOrderingState,
  interruptAndAwaitTerminal,
  isRetryableLifecycleTransportError,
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

function monitor(client: AppServerClient, worker: WorkerBinding, settled: boolean,
  publish: (value: Evidence) => void, refresh: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const activity = new CloudWorkerActivity();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 500;
  let scope: WorkerScope | null = null;
  let cursor = 0;
  let atTail = false;
  let stopping = false;
  let canStop = false;

  function dispose() {
    controller.abort();
    clearTimeout(timer);
  }

  function show(error: string | null = null, phase?: string) {
    if (signal.aborted) return;
    const view = activity.snapshot();
    publish({
      ...view,
      result: activity.terminal && scope ? { turn: scope.turnId, outcome: activity.terminal,
        answer: view.answer, issue: view.issue } : undefined,
      phase: activity.terminal ?? (stopping ? "Stopping" : phase ?? view.phase),
      error,
      stop: canStop && !stopping && !activity.terminal ? stop : null,
    });
  }

  async function stop() {
    if (!scope || !canStop || stopping || activity.terminal || signal.aborted) return;
    stopping = true;
    show();
    try {
      const current = await readWorkerScope(client, worker, signal);
      if (signal.aborted || activity.terminal) return;
      if (!current || !sameConversationScope(current, scope) || !canStop) {
        canStop = false;
        stopping = false;
        dispose();
        throw new Error("Worker attempt changed.");
      }
      const lifecycle = workerLifecycle(client, current, worker.userId);
      const afterSequence = cursor;
      await interruptAndAwaitTerminal({
        interruptTurn: request => client.interruptTurn(request),
        followTurnLifecycle: (request, options) => lifecycle.followTurnLifecycle({ ...request, afterSequence }, {
          ...options,
          signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
          waitForLifecycleChange: true,
        }),
      }, current, () => { canStop = false; });
      if (!signal.aborted && !activity.terminal) {
        dispose();
        refresh();
      }
    } catch (error) {
      if (!activity.terminal) throw error;
    } finally {
      stopping = false;
      show();
    }
  }

  function schedule() {
    if (signal.aborted || activity.terminal || settled) return;
    timer = setTimeout(() => void read(), delay);
    delay = Math.min(delay * 2, 8_000);
  }

  async function read() {
    try {
      if (!scope) scope = await readWorkerScope(client, worker, signal);
      if (!scope) {
        show(settled ? "Saved worker activity is unavailable." : null, settled ? "Unavailable" : "Preparing");
        schedule();
        return;
      }
      const lifecycle = workerLifecycle(client, scope, worker.userId);
      // Bound SDK duplicate tracking to a page. Only advance past a fully validated page.
      const order = createLifecycleOrderingState(scope.turnId, cursor, scope);
      const page = acceptLifecycleReplayPage(await lifecycle.replayLifecycleEvents({
        turnId: scope.turnId, afterSequence: cursor, limit: 128,
        ...(atTail ? { waitForChange: true as const } : {}),
      }, { signal }), order);
      if (signal.aborted) return;
      for (const event of page.events) activity.accept(event);
      cursor = order.lastSequence;
      if (page.events.length) delay = 500;
      atTail = page.nextSequence === null;
      if (!atTail && !activity.terminal) {
        timer = setTimeout(() => void read(), 0);
        return;
      }
      const active = !!worker.activeRunId && (!settled || !!page.recovery) && !activity.terminal;
      canStop = active && typeof client.interruptTurn === "function";
      if (page.recovery && !activity.terminal) {
        show("Worker recovery required.", "Recovery required");
        return;
      }
      if (settled && !activity.terminal) {
        show("Terminal activity is unavailable.", "Unavailable");
        return;
      }
      show(active && !canStop ? "Stopping is unavailable on this client." : null);
      schedule();
    } catch (error) {
      if (signal.aborted) return;
      canStop = false;
      if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") {
        show("Worker admission needs recovery.", "Recovery required");
        return;
      }
      if (error instanceof PlatformClientOperationError && error.code === "capability_unsupported") {
        show("Worker activity is unavailable on this client.", "Unavailable");
        return;
      }
      show("Could not read worker activity.", scope ? undefined : "Unavailable");
      if (isRetryableLifecycleTransportError(error) ||
          (error instanceof ConversationScopeHttpError && error.retryable)) schedule();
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
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  // Fresh host objects and timestamps must not restart the same long poll.
  const owner = useMemo(() => ({
    client, revision, settled, archivedAt, terminalId,
    worker: { id, userId, workspaceId, threadId, activeRunId, latestRunId },
  }), [client, revision, settled, archivedAt, terminalId, id, userId, workspaceId, threadId, activeRunId, latestRunId]);
  const [result, setResult] = useState<{ owner: typeof owner; value: Evidence } | null>(null);
  const missing = typeof client.getTurnScope !== "function" || typeof client.replayLifecycleEvents !== "function";
  const ready = !missing && !archivedAt && workspaceId && threadId && (activeRunId ?? latestRunId);
  useLayoutEffect(() => {
    if (!ready) return;
    return monitor(owner.client, owner.worker, owner.settled, value => setResult({ owner, value }), refresh);
  }, [owner, ready, refresh]);

  const fallback = savedWorkerPhase(session);
  const value = result?.owner === owner ? result.value : null;
  usePublishWorkerStop(client, session, value?.stop ?? null, refresh);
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
