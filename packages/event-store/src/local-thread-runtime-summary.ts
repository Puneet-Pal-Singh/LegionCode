import type Database from "better-sqlite3";
import {
  LifecycleEventSchema,
  PlatformEventSchema,
  ThreadInputQueueItemSchema,
  TurnBlockingStateSchema,
  type ItemId,
  type LifecycleEvent,
  type RunId,
  type Thread,
  type ThreadId,
  type TurnAdmission,
  type TurnId,
  type UserId,
  type WorkspaceId,
} from "@repo/platform-protocol";
import { LocalPersistenceError } from "./errors.js";

export type LocalThreadRuntimeScope = {
  threadId: ThreadId;
  userId: UserId;
  workspaceId: WorkspaceId;
};
export type LocalThreadRuntimeSummary = {
  latestAdmissionRunId: RunId;
  activityContext: NonNullable<Thread["activityContext"]>;
  activeLeafItemId: ItemId;
  lastTerminalTurnId: TurnId | null;
  activity: NonNullable<Thread["activity"]>;
  updatedAt: string;
};
type StoredEvent = {
  event_json: string;
  insertion_order: number;
  thread_id: string;
  turn_id: string | null;
  sequence: number;
  stream_id: string;
  stream_type: string;
};

type ThreadActivity = NonNullable<Thread["activity"]>;

function projectActivityEvent(event: LifecycleEvent): ThreadActivity | undefined {
  if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted") {
    return {
      turnId: event.turnId,
      finishedAt: event.createdAt,
      outcome: event.type === "turn.completed" ? "completed" : event.type === "turn.failed" ? "failed" : "stopped",
    };
  }
  if (event.type !== "turn.blocking_changed") return undefined;
  const blocking = TurnBlockingStateSchema.safeParse(event.payload.blockingState);
  if (!blocking.success) throw corrupt();
  const { kind } = blocking.data;
  return {
    turnId: event.turnId,
    blocking: kind === "waiting_for_approval" || kind === "waiting_for_user_input" ? kind : "none",
  };
}

function admissionContext(admission: TurnAdmission): NonNullable<Thread["activityContext"]> {
  // Project the admitted assignment, never infer a role from a generated title.
  const explore = admission.run.mode === "plan" && admission.clientRequestId.startsWith("local-child-explore-");
  return { harness: admission.run.harnessSelection?.selection?.harness ?? "native",
    ...(explore && { role: "explore" as const }) };
}

/** The sidebar reads only the latest admission's last activity transition. */
export function readLocalThreadActivity(
  database: Database.Database,
  scope: LocalThreadRuntimeScope,
  admission: TurnAdmission,
) {
  return { activity: latestActivity(database, scope, admission), activityContext: admissionContext(admission) };
}

function latestActivity(database: Database.Database, scope: LocalThreadRuntimeScope, admission: TurnAdmission): ThreadActivity {
  if (admission.run.threadId !== scope.threadId || admission.run.userId !== scope.userId ||
      admission.run.workspaceId !== scope.workspaceId) throw corrupt();
  const row = database.prepare(`SELECT * FROM events
    WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND turn_id = stream_id
      AND json_extract(event_json, '$.type') IN ('turn.blocking_changed', 'turn.completed', 'turn.failed', 'turn.interrupted')
    ORDER BY sequence DESC LIMIT 1`).get(admission.turn.id) as StoredEvent | undefined;
  let activity: ThreadActivity = { turnId: admission.turn.id, blocking: "none" };
  if (row) {
    const event = parseLifecycle(row.event_json);
    if (event.threadId !== scope.threadId || event.turnId !== admission.turn.id ||
      event.runAttemptId !== admission.runAttemptId || event.producer.id !== admission.run.workerId ||
      row.thread_id !== scope.threadId || row.turn_id !== admission.turn.id ||
      row.stream_type !== "turn" || row.stream_id !== admission.turn.id || row.sequence !== event.sequence) throw corrupt();
    const projected = projectActivityEvent(event);
    if (!projected) throw corrupt();
    activity = projected;
    if ("outcome" in activity) return activity;
  }
  const terminal = readPlatformTerminal(database, scope);
  if (terminal?.turnId === admission.turn.id && terminal.insertionOrder > (row?.insertion_order ?? 0)) {
    return terminal.activity;
  }
  return activity;
}

/** Read facts only. Admission and lifecycle writers remain the canonical owners.
 * Retain only item IDs and their assistant flag for the current admission. */
export function readLocalThreadRuntimeSummary(
  database: Database.Database,
  scope: LocalThreadRuntimeScope,
  admissions: Iterable<TurnAdmission>,
): LocalThreadRuntimeSummary | null {
  let summary: LocalThreadRuntimeSummary | null = null;
  let terminalOrder = 0;
  let lastTerminalTurnId: TurnId | null = null;
  const lifecycle = database.prepare(`SELECT * FROM events
    WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND turn_id = stream_id ORDER BY sequence`);
  for (const admission of admissions) {
    if (admission.run.threadId !== scope.threadId || admission.run.userId !== scope.userId ||
      admission.run.workspaceId !== scope.workspaceId) throw corrupt();
    if (admission.userMessage.type !== "user_message") throw corrupt();
    // All local runtimes bind canonical lifecycle to the admitted worker. This
    // read projection does not interpret driver selection or infer producer
    // ownership from the first event. Historical mismatches remain corrupt.
    const nativeInputOwner = admission.run.harnessSelection?.selection == null &&
      admission.userMessage.content.harnessSelection === undefined;
    let sequence = 0;
    let settled = false;
    let sidebarActivity: ThreadActivity = { turnId: admission.turn.id, blocking: "none" };
    let assistantLeaf: ItemId | undefined;
    let assistantSequence = 0;
    let userLeaf = admission.userMessage.id;
    let acceptedSequence = 0;
    let activity = admission.userMessage.createdAt;
    const assistantByItem = new Map<ItemId, boolean>();
    for (const row of lifecycle.iterate(admission.turn.id) as Iterable<StoredEvent>) {
      const event = parseLifecycle(row.event_json);
      if (event.threadId !== scope.threadId || event.turnId !== admission.turn.id ||
        event.runAttemptId !== admission.runAttemptId || event.producer.id !== admission.run.workerId ||
        row.thread_id !== scope.threadId ||
        row.turn_id !== admission.turn.id || row.stream_type !== "turn" ||
        row.stream_id !== admission.turn.id || event.sequence !== ++sequence ||
        row.sequence !== event.sequence || settled) throw corrupt();
      activity = laterTimestamp(activity, event.createdAt);
      sidebarActivity = projectActivityEvent(event) ?? sidebarActivity;
      if (nativeInputOwner && event.type === "turn.input.accepted") {
        const inputId = ThreadInputQueueItemSchema.shape.itemId.parse(event.payload.inputId);
        const savedRow = database.prepare(`SELECT * FROM events WHERE family='platform' AND stream_type='run'
          AND stream_id=? AND idempotency_key=?`).get(admission.run.id, `thread-input:${inputId}`) as StoredEvent | undefined;
        if (!savedRow) throw corrupt();
        const saved = readPlatformItem(database, scope, savedRow);
        if (saved.id !== `itm_input_${inputId.replaceAll("-", "")}` || saved.type !== "user_message" ||
            saved.role !== "user" || saved.status !== "completed" || saved.turnId !== admission.turn.id ||
            saved.runId !== admission.run.id || saved.parentItemId !== userLeaf ||
            saved.content.inputId !== inputId || saved.content.acceptedSequence !== event.sequence ||
            event.payload.transcriptMessageId !== `thread-input:${inputId}`) throw corrupt();
        userLeaf = saved.id;
        acceptedSequence = event.sequence;
      }
      // The ordered scan above already checked the start row's identity,
      // producer and sequence. A completion still requires a prior start.
      if (event.type === "item.started") {
        assistantByItem.set(event.itemId, event.payload.kind === "assistant_message");
      }
      if (event.type === "item.completed") {
        const assistant = assistantByItem.get(event.itemId);
        if (assistant === undefined) throw corrupt();
        if (assistant) {
          assistantLeaf = event.itemId;
          assistantSequence = event.sequence;
        }
      }
      if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted") {
        settled = true;
        if (row.insertion_order > terminalOrder) {
          terminalOrder = row.insertion_order;
          lastTerminalTurnId = event.turnId;
        }
      }
    }
    summary = {
      latestAdmissionRunId: admission.run.id,
      activityContext: admissionContext(admission),
      activeLeafItemId: settled && assistantLeaf && assistantSequence > acceptedSequence ? assistantLeaf : userLeaf,
      lastTerminalTurnId,
      activity: sidebarActivity,
      updatedAt: summary ? laterTimestamp(summary.updatedAt, activity) : activity,
    };
  }
  if (!summary) return null;
  // Compare shared insertion order, never independent producer timestamps.
  const terminal = readPlatformTerminal(database, scope);
  if (terminal && terminal.insertionOrder > terminalOrder) {
    summary.lastTerminalTurnId = terminal.turnId;
    if ("outcome" in summary.activity || terminal.turnId === summary.activity.turnId) {
      summary.activity = terminal.activity;
    }
  }
  return summary;
}

/** Synchronous admission precondition, using the same facts as Thread reads.
 * This does not repair/reparent a candidate already frozen for execution. */
export function readLocalThreadParents(
  database: Database.Database,
  scope: LocalThreadRuntimeScope,
  summary: LocalThreadRuntimeSummary | null,
): { parentTurnId: TurnId | null; parentItemId: ItemId | null } {
  const itemQuery = `SELECT * FROM events WHERE family = 'platform' AND thread_id = ?
    AND json_extract(event_json, '$.type') IN ('item.started', 'item.updated', 'item.completed')`;
  const leafRow = database.prepare(`${itemQuery} ORDER BY insertion_order DESC LIMIT 1`)
    .get(scope.threadId) as StoredEvent | undefined;
  const leaf = leafRow ? readPlatformItem(database, scope, leafRow) : null;
  // The existing platform projector retains the latest non-null item Run pointer.
  const runRow = leaf?.runId ? undefined : database.prepare(`${itemQuery}
    AND json_extract(event_json, '$.payload.item.runId') IS NOT NULL
    ORDER BY insertion_order DESC LIMIT 1`).get(scope.threadId) as StoredEvent | undefined;
  const latestRunId = leaf?.runId ?? (runRow ? readPlatformItem(database, scope, runRow).runId : null);
  return {
    parentTurnId: summary?.lastTerminalTurnId ?? readPlatformTerminal(database, scope)?.turnId ?? null,
    parentItemId: summary && summary.latestAdmissionRunId === latestRunId
      ? summary.activeLeafItemId : leaf?.id ?? null,
  };
}

function readPlatformTerminal(database: Database.Database, scope: LocalThreadRuntimeScope) {
  const row = database.prepare(`SELECT * FROM events WHERE family = 'platform'
    AND thread_id = ? AND json_extract(event_json, '$.type') IN ('turn.completed', 'turn.failed')
    ORDER BY insertion_order DESC LIMIT 1`).get(scope.threadId) as StoredEvent | undefined;
  if (!row) return null;
  const event = parsePlatform(row.event_json);
  if ((event.type !== "turn.completed" && event.type !== "turn.failed") ||
    event.threadId !== scope.threadId || event.workspaceId !== scope.workspaceId ||
    row.thread_id !== scope.threadId || row.stream_type !== event.scopeType ||
    row.stream_id !== event.scopeId || row.sequence !== event.sequence) throw corrupt();
  assertPlatformRunOwner(database, scope, event.runId);
  const { turn } = event.payload;
  return {
    turnId: turn.id,
    insertionOrder: row.insertion_order,
    activity: {
      turnId: turn.id,
      finishedAt: turn.completedAt ?? event.createdAt,
      outcome: turn.status === "cancelled" ? "stopped" : event.type === "turn.failed" ? "failed" : "completed",
    } as const,
  };
}

export function readLocalPlatformThreadActivity(database: Database.Database, scope: LocalThreadRuntimeScope) {
  return readPlatformTerminal(database, scope)?.activity;
}

function readPlatformItem(database: Database.Database, scope: LocalThreadRuntimeScope, row: StoredEvent) {
  const event = parsePlatform(row.event_json);
  if ((event.type !== "item.started" && event.type !== "item.updated" && event.type !== "item.completed") ||
    event.threadId !== scope.threadId || event.workspaceId !== scope.workspaceId ||
    row.thread_id !== scope.threadId || row.stream_type !== event.scopeType ||
    row.stream_id !== event.scopeId || row.sequence !== event.sequence) throw corrupt();
  if (event.runId !== null) assertPlatformRunOwner(database, scope, event.runId);
  return event.payload.item;
}

function assertPlatformRunOwner(database: Database.Database, scope: LocalThreadRuntimeScope, runId: RunId | null) {
  const row = database.prepare(`SELECT event_json FROM events WHERE family = 'platform'
    AND stream_type = 'run' AND stream_id = ? AND sequence = 1`).get(runId) as { event_json: string } | undefined;
  if (!row) throw corrupt();
  const event = parsePlatform(row.event_json);
  if (event.type !== "run.created" || event.threadId !== scope.threadId ||
    event.workspaceId !== scope.workspaceId || event.runId !== runId ||
    event.payload.run.userId !== scope.userId) throw corrupt();
}

function parseLifecycle(value: string) {
  try { return LifecycleEventSchema.parse(JSON.parse(value)); }
  catch { throw corrupt(); }
}
function parsePlatform(value: string) {
  try { return PlatformEventSchema.parse(JSON.parse(value)); }
  catch { throw corrupt(); }
}
function laterTimestamp(left: string, right: string): string {
  return Date.parse(right) > Date.parse(left) ? right : left;
}
function corrupt(): LocalPersistenceError {
  return new LocalPersistenceError("corrupt", "Local Thread runtime summary does not match canonical history");
}
