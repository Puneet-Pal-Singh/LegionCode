import { useLayoutEffect, useMemo, useState } from "react";
import {
  AppServerTransportError,
  ConversationScopeHttpError,
  PlatformClientOperationError,
  createLifecycleOrderingState,
  interruptAndAwaitTerminal,
  isRetryableLifecycleTransportError,
  replayLifecycleEventsWithRetry,
  sameConversationScope,
  type AppServerClient,
  linkedChatPresentation, savedCloudState, type LinkedChatState,
  type ConversationScope,
} from "@legioncode/sdk";
import { acceptLifecycleReplayPage } from "@legioncode/sdk/platform/lifecycle-ordering";
import { ProtocolTimestampSchema, type HostedSession } from "@repo/platform-protocol";
import { CloudWorkerActivity } from "./cloudWorkerActivity.js";
import { readWorkerScope, workerLifecycle, type WorkerBinding, type WorkerScope } from "./cloudWorkerScope.js";

export interface WorkerResult {
  turn: string; outcome: string; answer?: string; issue: string | null;
}

const connectionLabels = {
  preparing: "Preparing", reconnecting: "Reconnecting", recovery: "Recovery required", unavailable: "Unavailable",
};
type Connection = keyof typeof connectionLabels;

interface Evidence {
  state: LinkedChatState;
  scope?: ConversationScope;
  connection?: Connection;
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
  retry?: () => void;
}

function retryAdmission(error: unknown) {
  if (error instanceof ConversationScopeHttpError) {
    return error.retryable && error.status !== 401 && error.status !== 403 &&
      error.code !== "TURN_ADMISSION_RECOVERY_REQUIRED";
  }
  // turn/scope unwraps fetch errors, but a transport timeout can arrive intact.
  if (error instanceof AppServerTransportError) {
    return error.statusCode === undefined && (error.code === "timeout" || error.code === "transport");
  }
  return isRetryableLifecycleTransportError(error) || error instanceof TypeError ||
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "NetworkError"));
}

// A saved run has already had its admission window. Allow one further
// missing lookup for metadata lag, with a separate budget for transport errors.
const MAX_READ_ATTEMPTS = 6;
const HISTORY_MISSES = 2;

// Only initial reads can wait for admission. Stop always rechecks once
// and fails closed if the attempt is no longer available.
async function admission(client: AppServerClient, worker: WorkerBinding, signal: AbortSignal,
  history: boolean, waiting: (missing: boolean) => void) {
  let misses = 0;
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      const scope = await readWorkerScope(client, worker, signal);
      if (scope) return scope;
      misses++;
      if ((history && misses >= HISTORY_MISSES) || attempt >= MAX_READ_ATTEMPTS) return null;
      waiting(true);
    } catch (error) {
      signal.throwIfAborted();
      if (!retryAdmission(error) || attempt >= MAX_READ_ATTEMPTS) throw error;
      waiting(false);
    }
    signal.throwIfAborted();
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, 500 * 2 ** (attempt - 1));
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

type Snapshot = Omit<Evidence, "stop"> & { stop: ((owner: AbortSignal) => Promise<void>) | null };
type Listener = (value: Snapshot, scope: WorkerScope | null) => void;

function monitor(client: AppServerClient, worker: WorkerBinding, settled: boolean, publish: Listener, expected?: ConversationScope) {
  const controller = new AbortController();
  const { signal } = controller;
  const activity = new CloudWorkerActivity();
  let following = new AbortController();
  let scope: WorkerScope | null = null;
  let cursor = 0;
  let recovery = false;
  let stopping = false;
  let canStop = false;
  let lastConnection: Connection | undefined;
  let lastState: LinkedChatState | undefined;
  let lastError: string | null = null;
  let lastStop = false;

  function dispose() {
    controller.abort();
    following.abort();
  }

  function show(error: string | null = null, connection?: Connection) {
    if (signal.aborted) return;
    const view = activity.snapshot();
    const state = activity.terminal ? view.state : stopping ? "stopping" :
      connection === "recovery" ? "blocked" : view.state;
    const display = activity.terminal ? view.phase : stopping ? "Stopping" :
      connection ? connectionLabels[connection] : view.phase;
    const enabled = canStop && !stopping && !activity.terminal;
    // The tray consumes phase, settlement and Stop, never streaming deltas.
    if (!activity.terminal && lastConnection === connection && lastState === state && lastError === error && lastStop === enabled) return;
    lastConnection = connection;
    lastState = state;
    lastError = error;
    lastStop = enabled;
    const generation = following;
    publish({
      ...view, state, connection, scope: scope ?? undefined,
      retry: connection === "unavailable" ? () => {
        if (generation === following && !signal.aborted && !activity.terminal && !recovery && !stopping) restart();
      } : undefined,
      result: activity.terminal && scope ? { turn: scope.turnId, outcome: activity.terminal,
        answer: view.answer, issue: view.issue } : undefined,
      phase: display,
      error,
      stop: enabled ? owner => stop(owner, generation.signal) : null,
    }, scope);
  }

  async function stop(owner: AbortSignal, generation: AbortSignal) {
    owner.throwIfAborted();
    generation.throwIfAborted();
    if (activity.terminal) return;
    if (!scope || !canStop || stopping || signal.aborted) throw new Error("Worker is no longer active.");
    stopping = true;
    show();
    try {
      const command = AbortSignal.any([owner, generation, signal]);
      const current = await readWorkerScope(client, worker, command);
      command.throwIfAborted();
      if (activity.terminal) return;
      if (!current || !sameConversationScope(current, scope) || !canStop) {
        canStop = false;
        throw new Error("Worker attempt changed.");
      }
      // Settlement temporarily owns the stream, including for paired waits.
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
    } finally {
      stopping = false;
      if (!signal.aborted && !activity.terminal) {
        if (!recovery) restart();
        else show("Worker recovery required.", "recovery");
      }
    }
  }

  function restart() {
    following.abort();
    following = new AbortController();
    canStop = false;
    show(null, "reconnecting");
    void read();
  }

  // A paired wait may own the stream before the tray learns of settlement.
  function settle() {
    if (settled) return;
    settled = true;
    canStop = false;
    if (!activity.terminal && !recovery && !stopping && lastConnection !== "unavailable") restart();
  }

  async function read() {
    const tail = following.signal;
    try {
      const reconnect = () => show("Could not read worker activity.", "reconnecting");
      const verified = await admission(client, worker, tail, settled, missing =>
        missing && !settled ? show(null, "preparing") : reconnect());
      tail.throwIfAborted();
      if (!verified) return show("Worker admission is unavailable.", "unavailable");
      let failures = 0;
      function retryReplay() {
        tail.throwIfAborted();
        if (++failures >= MAX_READ_ATTEMPTS) throw new Error("Worker replay unavailable.");
        reconnect();
      }
      const pinned = scope ?? expected;
      if (pinned && !sameConversationScope(pinned, verified)) throw new Error("Worker attempt changed.");
      scope = verified;
      const lifecycle = workerLifecycle(client, scope, worker.userId);
      // Bound duplicate tracking during history replay to a validated page.
      while (!tail.aborted) {
        const order = createLifecycleOrderingState(scope.turnId, cursor, scope);
        const page = acceptLifecycleReplayPage(await replayLifecycleEventsWithRetry({
          replay: lifecycle.replayLifecycleEvents,
          options: { signal: tail, onLifecycleContinuationStatus: retryReplay },
        }, { turnId: scope.turnId, afterSequence: cursor, limit: 128 }), order);
        if (tail.aborted) return;
        failures = 0;
        for (const event of page.events) activity.accept(event);
        cursor = order.lastSequence;
        recovery ||= !!page.recovery;
        if (activity.terminal) return show();
        if (page.nextSequence === null) break;
      }
      if (recovery) return show("Worker recovery required.", "recovery");
      if (settled) return show("Terminal activity is unavailable.", "unavailable");

      // Let the SDK hold the live tail and own transport retry. Re-enable
      // Stop only after it has drained replay for this exact attempt.
      const events = lifecycle.followTurnLifecycle({ turnId: scope.turnId, afterSequence: cursor, replayLimit: 128 }, {
        signal: tail, expectedLifecycleAttempt: scope, waitForLifecycleChange: true,
        onLifecycleRecovery() {
          if (tail.aborted) return;
          recovery = true;
          canStop = false;
          // Stop future tail reads, but consume any terminal already
          // validated in this recovery page.
          following.abort();
          show("Worker recovery required.", "recovery");
        },
        onLifecycleContinuationStatus(status) {
          if (tail.aborted || recovery || activity.terminal) return;
          canStop = status === "following" && !!worker.activeRunId && typeof client.interruptTurn === "function";
          if (status === "reconnecting") retryReplay();
          if (status === "following") {
            failures = 0;
            show(canStop ? null : "Stopping is unavailable on this client.");
          }
        },
      });
      for await (const event of events) {
        if (signal.aborted || tail !== following.signal || (tail.aborted && !recovery)) return;
        activity.accept(event);
        cursor = event.sequence;
        if (activity.terminal) return show();
        if (!recovery) show();
      }
    } catch (error) {
      if (tail.aborted) return;
      canStop = false;
      if (recovery) return show("Worker recovery required.", "recovery");
      if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED") {
        show("Worker admission needs recovery.", "recovery");
        return;
      }
      if (error instanceof PlatformClientOperationError && error.code === "capability_unsupported") {
        show("Worker activity is unavailable on this client.", "unavailable");
        return;
      }
      show("Could not read worker activity.", "unavailable");
    }
  }

  void read();
  return { dispose, settle };
}

// Share admission, replay and live continuation, whichever consumer mounts
// first. Only mounted consumers retain the latest private snapshot.
type Stream = {
  listeners: Set<Listener>;
  last?: [Snapshot, WorkerScope | null];
  control: ReturnType<typeof monitor>;
};
const streams = new WeakMap<AppServerClient, Map<string, Stream>>();

function subscribe(client: AppServerClient, worker: WorkerBinding, settled: boolean, listen: Listener, expected?: ConversationScope) {
  const run = worker.activeRunId ?? worker.latestRunId;
  const key = JSON.stringify([worker.userId, worker.workspaceId, worker.id, worker.threadId, run, worker.latestRunId ?? run]);
  const directory = streams.get(client) ?? new Map<string, Stream>();
  streams.set(client, directory);
  let stream = directory.get(key);
  if (!stream) {
    const listeners = new Set<Listener>();
    const created: Stream = {
      listeners,
      control: monitor(client, worker, settled, (value, scope) => {
        created.last = [value, scope];
        for (const listener of listeners) listener(value, scope);
      }, expected),
    };
    directory.set(key, created);
    stream = created;
  }
  if (settled) stream.control.settle();
  stream.listeners.add(listen);
  if (stream.last) listen(...stream.last);
  return () => {
    if (!stream.listeners.delete(listen) || stream.listeners.size) return;
    directory.delete(key);
    stream.control.dispose();
  };
}

// A paired receipt permits waiting only. Never expose a command or an
// answer from a replacement attempt, even when the run ID is unchanged.
export async function waitForCloudWorker(client: AppServerClient, userId: string, expected: ConversationScope,
  signal: AbortSignal): Promise<WorkerResult | undefined> {
  signal.throwIfAborted();
  const worker = { id: expected.sessionId, userId, workspaceId: expected.workspaceId,
    threadId: expected.threadId, activeRunId: expected.runId, latestRunId: expected.runId };
  let release: (() => void) | undefined;
  let cancel: () => void = () => undefined;
  try {
    return await new Promise<WorkerResult | undefined>(resolve => {
      cancel = () => resolve(undefined);
      signal.addEventListener("abort", cancel, { once: true });
      release = subscribe(client, worker, false, (value, scope) => {
        if (signal.aborted || (scope && !sameConversationScope(scope, expected))) return cancel();
        if (value.result && scope) resolve(value.result);
        else if (value.connection === "recovery" || value.connection === "unavailable") cancel();
      }, expected);
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    release?.();
  }
}

export function savedWorkerPhase(session: HostedSession) {
  if (session.status === "idle" && !session.threadId && !session.lastTerminalTurnId) return "Awaiting assignment";
  return linkedChatPresentation(savedCloudState(session)).phase;
}

export function useCloudWorkerEvidence(client: AppServerClient, session: HostedSession): Evidence {
  const { id, userId, workspaceId, threadId, activeRunId, latestRunId, status, archivedAt } = session;
  const settled = status === "completed" || status === "failed" || !activeRunId;
  const terminalId = session.lastTerminalTurnId;
  const requestId = session.dispatch?.requestId;
  const runId = session.dispatch?.runId;
  // Fresh host objects and timestamps must not restart the same long poll.
  const owner = useMemo(() => ({
    client, settled, archivedAt, terminalId, requestId, runId,
    worker: { id, userId, workspaceId, threadId, activeRunId, latestRunId },
  }), [client, settled, archivedAt, terminalId, requestId, runId, id, userId, workspaceId, threadId, activeRunId, latestRunId]);
  const [result, setResult] = useState<{ owner: typeof owner; value: Evidence } | null>(null);
  const missing = typeof client.getTurnScope !== "function" || typeof client.replayLifecycleEvents !== "function";
  const ready = !missing && !archivedAt && workspaceId && threadId && (activeRunId ?? latestRunId);
  useLayoutEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const release = subscribe(owner.client, owner.worker, owner.settled, snapshot => {
      const retry = snapshot.retry;
      const command = snapshot.stop;
      const stop = !owner.settled && command ? () => command(controller.signal) : null;
      setResult({ owner, value: { ...snapshot, stop,
        retry: retry && (() => { if (!controller.signal.aborted) retry(); }),
      } });
    });
    return () => { controller.abort(); release(); };
  }, [owner, ready]);

  const fallback = savedWorkerPhase(session);
  const value = result?.owner === owner ? result.value : null;
  const saved = savedCloudState(session);
  const useSessionPhase = !value || (settled && !value.result && value.connection !== "recovery") ||
    (value.state === "queued" && (saved === "blocked" || saved === "waiting_for_approval" || saved === "waiting_for_user_input")) ||
    (value.state === "unknown" && !value.connection) ||
    (value.state === "interrupted" && saved === "stopped" && value.scope?.turnId === terminalId);
  return {
    state: useSessionPhase ? saved : value.state,
    scope: value?.scope,
    connection: value?.connection,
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
    retry: value?.retry,
  };
}
