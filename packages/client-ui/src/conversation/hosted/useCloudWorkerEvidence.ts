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
  RunIdSchema, TurnScopeBootstrapSchema,
  type AppServerClient,
  linkedChatPresentation, savedCloudState, type LinkedChatState,
  type ConversationScope,
} from "@legioncode/sdk";
import { acceptLifecycleReplayPage } from "@legioncode/sdk/platform/lifecycle-ordering";
import { ProtocolTimestampSchema, runIdFromTurnId, type HostedSession, type LifecycleEvent } from "@repo/platform-protocol";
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

function monitor(client: AppServerClient, worker: WorkerBinding, scope: WorkerScope,
  publish: (value: Snapshot) => void, refresh: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let activity = new CloudWorkerActivity();
  let following = new AbortController();
  let settled: boolean | undefined;
  let cursor = 0;
  let recovery = false;
  let receiptRetry = false;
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
      ...view, state, connection, scope,
      retry: connection === "unavailable" ? () => {
        if (generation === following && !signal.aborted && !activity.terminal && !recovery && !stopping) refresh();
      } : undefined,
      result: activity.terminal ? { turn: scope.turnId, outcome: activity.terminal,
        answer: view.answer, issue: view.issue } : undefined,
      phase: display,
      error,
      stop: enabled ? owner => stop(owner, generation.signal) : null,
    });
  }

  async function stop(owner: AbortSignal, generation: AbortSignal) {
    owner.throwIfAborted();
    generation.throwIfAborted();
    if (activity.terminal) return;
    if (!canStop || stopping || signal.aborted) throw new Error("Worker is no longer active.");
    stopping = true;
    show();
    try {
      const command = AbortSignal.any([owner, generation, signal]);
      const current = await readWorkerScope(client, worker, command);
      command.throwIfAborted();
      if (activity.terminal) return;
      if (settled || !current || !sameConversationScope(current, scope) || !canStop) {
        canStop = false;
        throw new Error("Worker attempt changed.");
      }
      // Settlement temporarily owns the stream, including for paired waits.
      following.abort();
      canStop = false;
      const lifecycle = workerLifecycle(client, current, worker.userId);
      let direct: LifecycleEvent | undefined;
      await interruptAndAwaitTerminal({
        async interruptTurn(request) {
          const response = await client.interruptTurn(request);
          direct = response.terminalEvent ?? undefined;
          return response;
        },
        async *followTurnLifecycle(request, options) {
          direct = undefined;
          const tail = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
          const events = lifecycle.followTurnLifecycle({ ...request, afterSequence: cursor, replayLimit: 128 }, {
            ...options, signal: tail, waitForLifecycleChange: true,
          });
          for await (const event of events) {
            tail.throwIfAborted();
            activity.accept(event);
            cursor = event.sequence;
            yield event;
          }
        },
      }, current, () => { canStop = false; });
      signal.throwIfAborted();
      // The SDK returns without following only for an exact terminal receipt.
      if (direct) await acceptSettlement(direct);
      show();
    } catch (error) {
      if (!activity.terminal) throw error;
    } finally {
      stopping = false;
      if (!signal.aborted && !activity.terminal) {
        if (recovery) {
          // Only clear the stopping phase if read() has finished the page.
          if (lastConnection === "recovery") show("Worker recovery required.", "recovery");
        } else {
          refresh();
          // A detached tray cannot restart a pinned reader's continuation.
          if (!signal.aborted) restart();
        }
      }
    }
  }

  async function acceptSettlement(terminal: LifecycleEvent) {
    if (terminal.sequence <= cursor) throw new Error("Worker settlement sequence changed.");
    // A completion can win the race with Stop. Fill any gap before exposing
    // answer text. Missing replay cannot invalidate the confirmed outcome.
    if (terminal.type === "turn.completed" && terminal.sequence > cursor + 1) {
      const replay = workerLifecycle(client, scope, worker.userId);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      try {
        for (let page = 0; page < MAX_READ_ATTEMPTS && cursor + 1 < terminal.sequence; page++) {
          const order = createLifecycleOrderingState(scope.turnId, cursor, scope);
          const saved = acceptLifecycleReplayPage(await replay.replayLifecycleEvents({
            turnId: scope.turnId, afterSequence: cursor, limit: 128,
          }, { signal: deadline }), order);
          for (const event of saved.events) {
            if (event.sequence >= terminal.sequence) break;
            activity.accept(event);
            cursor = event.sequence;
          }
          if (saved.nextSequence === null) break;
        }
      } catch {
        signal.throwIfAborted();
        // Only the terminal receipt is authoritative when replay fails.
      }
      if (cursor + 1 !== terminal.sequence || activity.terminal) activity = new CloudWorkerActivity();
    }
    activity.accept(terminal);
    cursor = terminal.sequence;
  }

  function restart() {
    receiptRetry = false;
    following.abort();
    following = new AbortController();
    canStop = false;
    show(null, "reconnecting");
    void read();
  }

  function setHistory(history: boolean, joiningReceipt: boolean) {
    const previous = settled;
    settled = history;
    if (previous === undefined) return void read();
    if (activity.terminal || recovery || stopping || signal.aborted) return;
    // Consume the retry before publishing the cached snapshot to the new
    // reader. Concurrent receipts then share the same cursor and read budget.
    if (lastConnection === "unavailable") {
      if (joiningReceipt && receiptRetry) restart();
    } else if (previous !== history) restart();
  }

  async function read() {
    const tail = following.signal;
    try {
      const reconnect = () => show("Could not read worker activity.", "reconnecting");
      let failures = 0;
      function retryReplay() {
        tail.throwIfAborted();
        if (++failures >= MAX_READ_ATTEMPTS) {
          // The SDK only reconnects for retryable transport failures.
          receiptRetry = true;
          throw new Error("Worker replay unavailable.");
        }
        reconnect();
      }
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
      if (recovery) return;
      if (settled) {
        receiptRetry = true;
        return show("Terminal activity is unavailable.", "unavailable");
      }

      // Let the SDK hold the live tail and own transport retry. Re-enable
      // Stop only after it has drained replay for this exact attempt.
      const events = lifecycle.followTurnLifecycle({ turnId: scope.turnId, afterSequence: cursor, replayLimit: 128 }, {
        signal: tail, expectedLifecycleAttempt: scope, waitForLifecycleChange: true,
        onLifecycleRecovery() {
          if (tail.aborted) return;
          recovery = true;
          canStop = false;
          // The SDK signals recovery before yielding this validated page.
          // Abort future reads while allowing its terminal event to win.
          following.abort();
        },
        onLifecycleContinuationStatus(status) {
          if (tail.aborted || recovery || activity.terminal) return;
          canStop = status === "following" && typeof client.interruptTurn === "function";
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
      if (tail.aborted || recovery) return;
      canStop = false;
      if (error instanceof PlatformClientOperationError && error.code === "capability_unsupported") {
        show("Worker activity is unavailable on this client.", "unavailable");
        return;
      }
      show("Could not read worker activity.", "unavailable");
    } finally {
      // The iterator may finish normally or reject the next read on abort.
      if (recovery && !activity.terminal && !signal.aborted && tail === following.signal) {
        show("Worker recovery required.", "recovery");
      }
    }
  }

  return { dispose, setHistory };
}

// A run may have multiple admitted turns with independent receipt deadlines.
type Subscriber = {
  listen: Listener;
  expected?: WorkerScope;
  settled: boolean;
  terminalId?: string | null;
  feed?: Feed;
};
type Feed = {
  readers: Set<Subscriber>;
  scope: WorkerScope;
  control: ReturnType<typeof monitor>;
  last?: Snapshot;
  terminalKnown: boolean;
};
type Run = ReturnType<typeof createRun>;
const runs = new WeakMap<AppServerClient, Map<string, Run>>();

function subscribe(client: AppServerClient, worker: WorkerBinding, settled: boolean, listen: Listener,
  options: { expected?: WorkerScope; terminalId?: string | null; newMessage?: boolean }) {
  const { expected, terminalId } = options;
  const run = worker.activeRunId ?? worker.latestRunId;
  const key = JSON.stringify([worker.userId, worker.workspaceId, worker.id, worker.threadId, run, worker.latestRunId ?? run]);
  const directory = runs.get(client) ?? new Map<string, Run>();
  runs.set(client, directory);
  const entry = directory.get(key) ?? createRun(client, worker);
  directory.set(key, entry);
  // Authority belongs to the subscriber, independent of who opened the feed.
  const subscriber: Subscriber = {
    expected, settled, terminalId,
    listen: !expected && !settled && worker.activeRunId ? listen :
      (value, scope) => listen({ ...value, stop: null }, scope),
  };
  entry.add(subscriber, options.newMessage);
  return () => {
    if (entry.remove(subscriber)) directory.delete(key);
  };
}

function createRun(client: AppServerClient, worker: WorkerBinding) {
  const trays = new Set<Subscriber>();
  const feeds = new Set<Feed>();
  let lookup: AbortController | undefined;

  function status(connection: Connection, error: string | null = null): Snapshot {
    return { ...new CloudWorkerActivity().snapshot(), phase: connectionLabels[connection],
      connection, error, stop: null, retry: connection === "unavailable" ? () => refresh() : undefined };
  }

  function update(feed: Feed, joiningReceipt = false) {
    if (!feed.readers.size) {
      feeds.delete(feed);
      feed.control.dispose();
      return;
    }
    const readers = [...feed.readers];
    feed.terminalKnown ||= readers.some(reader => reader.settled && reader.terminalId === feed.scope.turnId);
    feed.control.setHistory(feed.terminalKnown || readers.every(reader => reader.settled), joiningReceipt);
  }

  function detach(reader: Subscriber) {
    const feed = reader.feed;
    if (!feed) return;
    reader.feed = undefined;
    feed.readers.delete(reader);
    update(feed);
  }

  function open(scope: WorkerScope): Feed {
    const feed: Feed = {
      scope, readers: new Set(), terminalKnown: false,
      control: monitor(client, worker, scope, value => {
        feed.last = value;
        for (const reader of feed.readers) reader.listen(value, scope);
      }, () => {
        if (!feeds.has(feed)) return;
        for (const tray of trays) {
          if (tray.feed !== feed) continue;
          detach(tray);
          tray.listen(status("reconnecting"), null);
        }
        refresh();
      }),
    };
    feeds.add(feed);
    return feed;
  }

  function bind(reader: Subscriber, scope: WorkerScope) {
    if (reader.feed && sameConversationScope(reader.feed.scope, scope)) return;
    detach(reader);
    const feed = [...feeds].find(candidate => sameConversationScope(candidate.scope, scope)) ?? open(scope);
    reader.feed = feed;
    feed.readers.add(reader);
    update(feed, !!reader.expected);
    reader.listen(feed.last ?? status("preparing"), scope);
  }

  // Only the tray follows latest admission. Its lookup never owns a receipt.
  function refresh(rechecked = false) {
    if (!trays.size || lookup) return;
    const request = new AbortController();
    lookup = request;
    const initial = new Set(trays);
    const history = [...initial].every(reader => reader.settled);
    function failed(value: Snapshot) {
      if (request.signal.aborted) return;
      lookup = undefined;
      for (const tray of trays) {
        detach(tray);
        tray.listen(value, null);
      }
    }
    void admission(client, worker, request.signal, history, missing => {
      for (const tray of trays) if (!tray.feed) tray.listen(status(missing && !history ? "preparing" : "reconnecting"), null);
    }).then(scope => {
      if (request.signal.aborted) return;
      lookup = undefined;
      if (!scope) return failed(status("unavailable", "Worker admission is unavailable."));
      // An active row's last terminal belongs to the preceding turn. A
      // settled row names the turn whose result it can display.
      const conflicts = (tray: Subscriber) => !!tray.terminalId &&
        (tray.settled ? tray.terminalId !== scope.turnId : tray.terminalId === scope.turnId);
      if ([...trays].some(tray => (!rechecked && conflicts(tray)) ||
          (!initial.has(tray) && tray.terminalId && (!tray.settled || conflicts(tray))))) {
        return refresh(true);
      }
      for (const tray of trays) {
        if (conflicts(tray)) {
          detach(tray);
          tray.listen(status("unavailable", "Worker admission does not match the session."), null);
        } else bind(tray, scope);
      }
    }, error => {
      if (error instanceof ConversationScopeHttpError && error.code === "TURN_ADMISSION_RECOVERY_REQUIRED")
        failed(status("recovery", "Worker admission needs recovery."));
      else failed(status("unavailable", "Could not read worker admission."));
    });
  }

  return {
    add(reader: Subscriber, newMessage = false) {
      if (!reader.expected) {
        trays.add(reader);
        refresh();
        return;
      }
      bind(reader, reader.expected);
      // Reopening a receipt must not disturb a newer turn. Only a fresh
      // submission signals that the tray may need a new admission.
      if (newMessage && [...trays].some(tray => !sameConversationScope(tray.feed?.scope, reader.expected))) {
        lookup?.abort();
        lookup = undefined;
        for (const tray of trays) {
          if (sameConversationScope(tray.feed?.scope, reader.expected)) continue;
          detach(tray);
          tray.listen(status("preparing"), null);
        }
        refresh();
      }
    },
    remove(reader: Subscriber) {
      detach(reader);
      if (trays.delete(reader) && !trays.size) {
        lookup?.abort();
        lookup = undefined;
      }
      return !trays.size && !feeds.size;
    },
  };
}

// A hosted receipt permits waiting only. Never expose a command or an
// answer from a replacement attempt, even when the run ID is unchanged.
export async function waitForCloudWorker(client: AppServerClient, userId: string, expected: ConversationScope,
  signal: AbortSignal, source: "receipt" | "new-message" = "receipt"): Promise<WorkerResult | undefined> {
  signal.throwIfAborted();
  const scope = { ...TurnScopeBootstrapSchema.parse(expected), sessionId: expected.sessionId,
    runId: RunIdSchema.parse(expected.runId) };
  if (!userId || !scope.sessionId || runIdFromTurnId(scope.turnId) !== scope.runId ||
      !sameConversationScope(scope, expected)) return undefined;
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
      }, { expected: scope, newMessage: source === "new-message" });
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
    }, { terminalId: owner.terminalId });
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
