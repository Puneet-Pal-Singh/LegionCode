import { commitWorkerReport } from "./HostedWorkerCheckpoint.js";
import {
  EventStoreError,
  WorkerParentSchema, transitionWorkerDelivery, type WorkerDeliveryStore,
  LifecycleReplayPage,
  createStableEventFingerprint,
  type LifecycleEventStore,
  type ReplayLifecycleEventsInput,
  type ReplayLifecycleEventsResult,
} from "@repo/event-store";
import {
  LifecycleEventSchema,
  type LifecycleEvent,
} from "@repo/platform-protocol/lifecycle";
import { userIdFromExternalId, workspaceIdFromExternalId, ThreadInputReceiptSchema } from "@repo/platform-protocol";
import { ChatImageAttachmentRefSchema } from "@repo/shared-types";
import type { TurnAdmissionRecord } from "../turn-admissions/types.js";
import type { SqlClient, SqlQueryResult, SqlRow } from "../sql.js";
import { PostgresTranscriptRepository } from "../sessions/PostgresTranscriptRepository.js";

interface LifecycleEventRow extends SqlRow {
  event_json?: unknown;
  sequence?: number | string;
}

interface AdmissionRow extends SqlRow {
  session_id?: string;
  thread_id?: string;
  run_attempt_id?: string;
  run_id?: string;
  revision_of_turn_id?: string | null;
  admission_state?: "reserved" | "admitted";
}

interface SessionRow extends SqlRow {
  session_id?: string;
  last_sequence?: number | string;
  active_run_id?: string | null;
  latest_turn_id?: string | null;
}

interface TranscriptProjectionRow extends SqlRow {
  message_id?: string;
}

interface ThreadInputProjectionRow extends SqlRow {
  id?: string;
  session_id?: string;
  user_id?: string;
  thread_id?: string;
  workspace_id?: string;
  client_input_id?: string;
  delivery?: "queue" | "steer";
  target_turn_id?: string | null;
  target_run_attempt_id?: string | null;
  content_json?: unknown;
  state?: string;
  accepted_sequence?: number | string | null;
}

export class PostgresLifecycleEventStore implements LifecycleEventStore {
  constructor(
    private readonly client: SqlClient,
    private readonly options: { validateAdmission?: boolean } = {},
  ) {}

  /** The admission fence excludes further delivery writes. A result can be
   * durable before the matching completion observation. Never expose its body
   * or claim mail on behalf of a lost parent. */
  async readFencedWorkerResults(admission: TurnAdmissionRecord, claimId?: string) {
    const { rows } = await this.client.query(`SELECT d.entries FROM canonical_turn_admissions a
      JOIN sessions s ON s.id=a.session_id
      LEFT JOIN private_worker_deliveries d ON d.turn_id=a.turn_id AND d.run_attempt_id=a.run_attempt_id
      WHERE s.user_id=$1 AND a.session_id=$2 AND a.workspace_id=$3 AND a.run_id=$4
        AND a.thread_id=$5 AND a.turn_id=$6 AND a.run_attempt_id=$7
        AND a.admission_state='admitted' AND a.execution_state='recovery_required'
        AND ($8::text IS NULL OR a.execution_claim_id=$8)`,
      [admission.userId, admission.sessionId, admission.workspaceId, admission.runId,
        admission.threadId, admission.turnId, admission.runAttemptId, claimId ?? null]);
    if (rows.length !== 1) throw new Error("Worker recovery fence changed");
    // The transition validates a copy. Only terminal append persists disposition.
    return transitionWorkerDelivery(rows[0]!.entries ?? [], null).entries
      .filter(entry => entry.kind === "result")
      .map(({ workerId, childTurnId }) => ({ workerId, childTurnId }));
  }

  readonly workerDelivery: WorkerDeliveryStore = (value, command) => this.client.transaction(async tx => {
    const parent = WorkerParentSchema.parse(value);
    await lockCanonicalLifecycleTurn(tx, parent.turnId);
    if (command.type === "claim") {
      const existing = await tx.query("SELECT 1 FROM private_worker_deliveries WHERE turn_id=$1 AND run_attempt_id=$2",
        [parent.turnId, parent.runAttemptId]);
      if (!existing.rows.length) return [];
    }
    const owner = await tx.query(`SELECT s.user_id, a.workspace_id FROM canonical_turn_admissions a
      JOIN sessions s ON s.id=a.session_id AND s.current_turn_id=a.turn_id AND s.active_run_id=a.run_id
      WHERE a.turn_id=$1 AND a.run_attempt_id=$2 AND a.run_id=$3 AND a.thread_id=$4
      AND a.admission_state='admitted'
      AND a.execution_state='running' FOR UPDATE OF s, a`,
      [parent.turnId, parent.runAttemptId, parent.runId, parent.threadId]);
    const row = owner.rows[0];
    if (typeof row?.user_id !== "string" || typeof row.workspace_id !== "string" ||
        userIdFromExternalId(row.user_id) !== parent.userId ||
        workspaceIdFromExternalId(row.workspace_id) !== parent.workspaceId) throw new Error("Worker parent is no longer active");
    return updateDelivery(tx, parent.turnId, parent.runAttemptId, command);
  });

  async append(event: LifecycleEvent): Promise<LifecycleEvent> {
    return (await this.appendBatch([event]))[0] as LifecycleEvent;
  }

  async appendBatch(
    events: readonly LifecycleEvent[],
  ): Promise<readonly LifecycleEvent[]> {
    const parsed = events.map((event) => LifecycleEventSchema.parse(event));
    return await this.client.transaction(async (tx) => {
      const result: LifecycleEvent[] = [];
      // The advisory lock spans this transaction. Only a new insert proves
      // the stream tail, since an idempotent retry can return an older event.
      const insertedTails = new Map<string, LifecycleEvent>();
      for (const event of parsed) {
        const admission = this.options.validateAdmission === false
          ? null
          : await assertAdmittedIdentity(tx, event);
        const appended = await appendOne(tx, event, insertedTails);
        if (admission) {
          if (appended.type === "turn.input.accepted") {
            await projectAcceptedThreadInput(tx, appended, admission);
          }
          if (appended.type === "turn.input.applied") {
            await projectAppliedThreadInput(tx, appended, admission);
          }
          if (appended.type === "assistant_message.delta") {
            await projectAssistantMessageDelta(tx, appended, admission);
          }
          if (isTerminalLifecycleEventType(appended.type)) {
            const stopped = appended.type === "turn.interrupted" ||
              (appended.type === "turn.failed" && appended.payload.outcome.stopRequested === true);
            if (stopped) {
              // A saved worker can still belong to an earlier turn. Remove
              // only this sender's unconsumed mail, preserving queue order.
              await tx.query(`UPDATE hosted_workers SET idle_messages=COALESCE((
                SELECT jsonb_agg(mail.entry ORDER BY mail.ordinality)
                FROM jsonb_array_elements(idle_messages) WITH ORDINALITY AS mail(entry, ordinality)
                WHERE NOT (mail.entry @> $2::jsonb)
              ), '[]'::jsonb)
              WHERE session_id=$1 AND idle_messages @> jsonb_build_array($2::jsonb)`,
              [requiredString(admission.session_id, "session_id"),
                JSON.stringify({ sender: { turnId: appended.turnId, attemptId: appended.runAttemptId } })]);
            }
            // Fence unfinished generations in the same transaction as terminal replay.
            // A transient parent failure leaves independent read-only checkpoints intact.
            await tx.query(`UPDATE hosted_workers SET state=$3, checkpoint='[]', idle_messages='[]', updated_at=now()
              WHERE turn_id=$1 AND attempt_id=$2 AND (state IN ('running','checkout_required')
                OR (state='ready' AND ($3='stopped' OR NOT EXISTS (
                  SELECT 1 FROM canonical_lifecycle_events e WHERE e.turn_id=$1 AND e.run_attempt_id=$2
                    AND e.thread_id=hosted_workers.thread_id AND e.event_type='delegation.observed'
                    AND e.event_json->'payload'->>'provider'='native'
                    AND e.event_json->'payload'->>'delegationId'=hosted_workers.worker_id
                    AND e.event_json->'payload'->>'childTurnId'=hosted_workers.worker_id || '_' || hosted_workers.generation
                    AND e.event_json->'payload'->>'status'='completed'
                ))))`, [appended.turnId, appended.runAttemptId,
              stopped ? "stopped" : "non_resumable"]);
            await updateDelivery(tx, appended.turnId, appended.runAttemptId, null, appended.type === "turn.completed");
            const settledCurrent = await projectTerminalStatus(tx, appended, admission);
            await projectUndeliveredThreadInputs(tx, appended, admission, settledCurrent);
          }
        }
        result.push(appended);
      }
      return result;
    });
  }

  async replay(
    input: ReplayLifecycleEventsInput,
  ): Promise<ReplayLifecycleEventsResult> {
    validateReplay(input);
    // The bounded SQL query can trim the candidate prefix before append().
    const page = new LifecycleReplayPage(input.maxBytes === undefined ? input : { ...input, endAtTail: false });
    const bounds = [input.turnId, input.afterSequence ?? 0, input.limit] as const;
    const result = input.maxBytes === undefined
      ? await this.client.query<LifecycleEventRow>(REPLAY_SQL, bounds)
      : await this.client.query<LifecycleEventRow>(REPLAY_BOUNDED_SQL, [...bounds, input.maxBytes]);
    for (const row of result.rows) {
      if (!page.append(readEvent(row))) break;
    }
    return page.result();
  }

  /** Read the first page of several independent turns with one indexed seek
   * per turn. Keep the combined result within the single-page row ceiling. */
  async replayStarts(
    turnIds: readonly ReplayLifecycleEventsInput["turnId"][],
  ): Promise<ReadonlyMap<string, ReplayLifecycleEventsResult>> {
    if (turnIds.length < 1 || turnIds.length > 8 || new Set(turnIds).size !== turnIds.length) {
      throw new EventStoreError("invalid_replay_limit", "Expected one to eight distinct lifecycle streams");
    }
    const limit = Math.floor(1_000 / turnIds.length);
    const pages = new Map<string, LifecycleReplayPage>();
    for (const turnId of turnIds) {
      pages.set(turnId, new LifecycleReplayPage({ turnId, afterSequence: null, limit, endAtTail: true }));
    }
    const result = await this.client.query<LifecycleEventRow & { turn_id: string }>(
      REPLAY_STARTS_SQL, [JSON.stringify(turnIds), limit],
    );
    for (const row of result.rows) {
      const page = pages.get(row.turn_id);
      if (!page) throw new EventStoreError("corrupt_event_stream", "Unexpected lifecycle replay stream");
      page.append(readEvent(row));
    }
    return new Map([...pages].map(([id, page]) => [id, page.result()] as const));
  }
}

async function assertAdmittedIdentity(
  client: SqlClient,
  event: LifecycleEvent,
): Promise<AdmissionRow> {
  const result = await client.query<AdmissionRow>(READ_ADMISSION_FOR_EVENT_SQL, [event.turnId]);
  const row = result.rows[0];
  if (
    !row ||
    row.admission_state !== "admitted" ||
    row.thread_id !== event.threadId ||
    row.run_attempt_id !== event.runAttemptId
  ) {
    throw new EventStoreError(
      "corrupt_event_stream",
      "Lifecycle event identity does not match an admitted turn",
    );
  }
  return row;
}

async function projectAssistantMessageDelta(
  client: SqlClient,
  event: LifecycleEvent,
  admission: AdmissionRow,
): Promise<void> {
  if (event.type !== "assistant_message.delta") return;
  const delta = event.payload.delta;
  const canonicalPhase = event.payload.phase;
  if (canonicalPhase !== "commentary" && canonicalPhase !== "final_answer") return;
  if (!delta) return;
  const sessionId = requiredString(admission.session_id, "session_id");
  const runId = requiredString(admission.run_id, "run_id");
  const sessionResult = await client.query<SessionRow>(READ_SESSION_BY_THREAD_SQL, [sessionId, event.threadId]);
  const session = sessionResult.rows[0];
  if (!session || session.session_id !== sessionId) {
    throw new EventStoreError("corrupt_event_stream", "Admitted lifecycle thread has no matching transcript session");
  }

  const key = `${event.turnId}:${event.runAttemptId}:${event.itemId}:${canonicalPhase}`;
  const insertedMessage = await client.query<TranscriptProjectionRow>(INSERT_ASSISTANT_ITEM_SQL, [
    sessionId,
    runId,
    event.turnId,
    event.runAttemptId,
    event.itemId,
    canonicalPhase,
    key,
  ]);
  const messageId = insertedMessage.rows[0]?.message_id;
  const existingMessage = messageId
    ? null
    : await client.query<TranscriptProjectionRow>(READ_ASSISTANT_ITEM_SQL, [
        sessionId,
        event.turnId,
        event.runAttemptId,
        event.itemId,
        canonicalPhase,
      ]);
  const resolvedMessageId = messageId ?? existingMessage?.rows[0]?.message_id;
  if (!resolvedMessageId) throw new EventStoreError("corrupt_event_stream", "Assistant transcript item projection is missing");

  const priorPart = await client.query<TranscriptProjectionRow>(READ_PROJECTED_EVENT_PART_SQL, [event.eventId]);
  if (priorPart.rows[0]) return;
  const sequenceResult = await client.query<SessionRow>(ALLOCATE_SESSION_SEQUENCE_SQL, [session.session_id]);
  const sequence = sequenceResult.rows[0]?.last_sequence;
  if (sequence === undefined) throw new EventStoreError("corrupt_event_stream", "Transcript session sequence allocation failed");
  const content = {
    text: delta,
    metadata: {
      canonicalIdentity: {
        threadId: event.threadId,
        turnId: event.turnId,
        runAttemptId: event.runAttemptId,
        ...(admission.revision_of_turn_id ? { revisionOfTurnId: admission.revision_of_turn_id } : {}),
      },
      phase: canonicalPhase,
      itemId: event.itemId,
    },
  };
  await client.query(INSERT_ASSISTANT_DELTA_PART_SQL, [
    sessionId,
    resolvedMessageId,
    runId,
    Number(sequence),
    JSON.stringify(content),
    event.eventId,
    event.createdAt,
  ]);
}

async function projectAcceptedThreadInput(
  client: SqlClient,
  event: LifecycleEvent,
  admission: AdmissionRow,
): Promise<void> {
  if (event.type !== "turn.input.accepted") return;
  if (!admission.session_id || !admission.run_id) {
    throw new EventStoreError("corrupt_event_stream", "Accepted input has no admitted transcript scope");
  }
  const inputResult = await client.query<ThreadInputProjectionRow>(READ_ACCEPTED_THREAD_INPUT_SQL, [
    event.payload.inputId,
    admission.session_id,
    event.threadId,
    event.turnId,
    event.runAttemptId,
    event.payload.clientInputId,
    event.sequence,
  ]);
  const input = inputResult.rows[0];
  if (!input?.id || !input.user_id || !input.workspace_id || !input.content_json) {
    throw new EventStoreError("corrupt_event_stream", "Accepted input does not match a durable inbox row");
  }
  const storedContent = parseStoredThreadInputContent(input.content_json);
  const images = storedContent.mediaRefs.map((ref) => ChatImageAttachmentRefSchema.parse(ref));
  const transcript = new PostgresTranscriptRepository(client, undefined, true);
  await transcript.appendMessageToExistingSession({
    sessionId: admission.session_id,
    runId: admission.run_id,
    role: "user",
    clientMessageId: event.payload.transcriptMessageId,
    dedupeKey: `thread-input:${input.id}`,
    parts: [{
      type: "text",
      content: {
        text: storedContent.text,
        metadata: {
          canonicalIdentity: {
            threadId: event.threadId,
            turnId: event.turnId,
            runAttemptId: event.runAttemptId,
            inputId: event.payload.inputId,
            acceptedSequence: event.sequence,
          },
          ...(images.length > 0 ? { imageAttachments: images } : {}),
        },
      },
    }],
  });

  const receipt = ThreadInputReceiptSchema.parse({
    status: "accepted",
    clientInputId: event.payload.clientInputId,
    inputId: event.payload.inputId,
    targetTurnId: event.turnId,
    targetRunAttemptId: event.runAttemptId,
    acceptedSequence: event.sequence,
  });
  const updated = await client.query<ThreadInputProjectionRow>(PROJECT_ACCEPTED_THREAD_INPUT_SQL, [
    requiredString(input.session_id, "input.session_id"),
    requiredString(input.id, "input.id"),
    event.sequence,
    JSON.stringify(receipt),
  ]);
  if (!updated.rows[0]) {
    const existing = await client.query<ThreadInputProjectionRow>(READ_ACCEPTED_THREAD_INPUT_SEQUENCE_SQL, [requiredString(input.session_id, "input.session_id"), requiredString(input.id, "input.id")]);
    if (Number(existing.rows[0]?.accepted_sequence) !== event.sequence) {
      throw new EventStoreError("corrupt_event_stream", "Accepted inbox receipt could not be projected");
    }
  } else {
    await client.query(INCREMENT_THREAD_INPUT_REVISION_SQL, [requiredString(input.session_id, "input.session_id"), event.threadId]);
  }
}

async function projectAppliedThreadInput(
  client: SqlClient,
  event: LifecycleEvent,
  admission: AdmissionRow,
): Promise<void> {
  if (event.type !== "turn.input.applied") return;
  if (!admission.session_id) {
    throw new EventStoreError("corrupt_event_stream", "Applied input has no admitted inbox scope");
  }
  const receipt = ThreadInputReceiptSchema.parse({
    status: "applied",
    inputId: event.payload.inputId,
    targetTurnId: event.turnId,
    targetRunAttemptId: event.runAttemptId,
    acceptedSequence: event.payload.acceptedSequence,
    appliedSequence: event.sequence,
    modelStep: event.payload.modelStep,
    contextRevision: event.payload.contextRevision,
  });
  const updated = await client.query<ThreadInputProjectionRow>(PROJECT_APPLIED_THREAD_INPUT_SQL, [
    admission.session_id,
    event.payload.inputId,
    event.payload.acceptedSequence,
    event.sequence,
    event.payload.modelStep,
    event.payload.contextRevision,
    JSON.stringify(receipt),
  ]);
  if (!updated.rows[0]) {
    const existing = await client.query<ThreadInputProjectionRow>(READ_APPLIED_THREAD_INPUT_SEQUENCE_SQL, [admission.session_id, event.payload.inputId]);
    if (Number(existing.rows[0]?.accepted_sequence) !== event.payload.acceptedSequence || Number(existing.rows[0]?.applied_sequence) !== event.sequence) {
      throw new EventStoreError("corrupt_event_stream", "Applied inbox receipt has no matching accepted input");
    }
  } else {
    await client.query(INCREMENT_THREAD_INPUT_REVISION_SQL, [admission.session_id, event.threadId]);
  }
}

async function projectUndeliveredThreadInputs(
  client: SqlClient,
  event: LifecycleEvent,
  admission: AdmissionRow,
  settledCurrent: boolean,
): Promise<void> {
  if (!isTerminalLifecycleEventType(event.type)) return;
  if (!admission.session_id) return;
  const pending = await client.query<ThreadInputProjectionRow>(READ_UNDELIVERED_THREAD_INPUTS_SQL, [
    admission.session_id,
    event.turnId,
    event.runAttemptId,
  ]);
  // A completed turn can still leave accepted steering unapplied. As with
  // Stop and failure, require an explicit start before consuming more work.
  if (settledCurrent && event.type === "turn.completed" && pending.rows.length > 0) {
    await client.query(PAUSE_THREAD_INPUT_QUEUE_SQL, [
      admission.session_id, event.threadId, "Steering delivery requires reconciliation.",
    ]);
  }
  for (const row of pending.rows) {
    if (!row.id || row.accepted_sequence == null) continue;
    const receipt = ThreadInputReceiptSchema.parse({
      status: "unconfirmed",
      inputId: row.id,
      targetTurnId: event.turnId,
      targetRunAttemptId: event.runAttemptId,
      acceptedSequence: Number(row.accepted_sequence),
      terminalSequence: event.sequence,
    });
    const updated = await client.query<ThreadInputProjectionRow>(MARK_THREAD_INPUT_UNDELIVERED_SQL, [
      admission.session_id,
      row.id,
      JSON.stringify(receipt),
    ]);
    if (updated.rows[0]) {
      await client.query(INCREMENT_THREAD_INPUT_REVISION_SQL, [admission.session_id, event.threadId]);
    }
  }
}

function parseStoredThreadInputContent(value: unknown): { text: string; mediaRefs: unknown[] } {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new EventStoreError("corrupt_event_stream", "Stored inbox content is invalid");
  }
  const content = parsed as Record<string, unknown>;
  if (typeof content.text !== "string" || !Array.isArray(content.mediaRefs)) {
    throw new EventStoreError("corrupt_event_stream", "Stored inbox content is invalid");
  }
  return { text: content.text, mediaRefs: content.mediaRefs };
}

async function projectTerminalStatus(
  client: SqlClient,
  event: LifecycleEvent,
  admission: AdmissionRow,
): Promise<boolean> {
  if (!admission.session_id || !admission.run_id) return false;
  const activeResult = await client.query<SessionRow>(READ_ACTIVE_TURN_SQL, [admission.session_id]);
  const active = activeResult.rows[0];
  await client.query(SETTLE_ADMISSION_EXECUTION_SQL, [event.turnId]);
  const state = event.type === "turn.completed" ? "completed" : event.type === "turn.interrupted" ? "paused" : "failed";
  const runState = event.type === "turn.completed" ? "completed" : event.type === "turn.interrupted" ? "cancelled" : "failed";
  await client.query(SETTLE_RUN_STATUS_SQL, [admission.run_id, admission.session_id, runState, event.createdAt, event.turnId]);
  // A late terminal still owns its admission and steering receipts. Only
  // the session's current turn can change the session or pause its queue.
  if (active?.active_run_id !== admission.run_id || active.latest_turn_id !== event.turnId) return false;
  await client.query(SETTLE_ACTIVE_SESSION_SQL, [admission.session_id, admission.run_id, state, event.createdAt, event.turnId]);
  if (event.type === "turn.failed" || event.type === "turn.interrupted") {
    await client.query(PAUSE_THREAD_INPUT_QUEUE_SQL, [admission.session_id, event.threadId, event.type]);
  }
  return true;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) {
    throw new EventStoreError("corrupt_event_stream", `Lifecycle admission is missing ${field}`);
  }
  return value;
}

async function appendOne(
  client: SqlClient,
  event: LifecycleEvent,
  insertedTails: Map<string, LifecycleEvent>,
): Promise<LifecycleEvent> {
  const tail = insertedTails.get(event.turnId);
  if (!tail) await lockCanonicalLifecycleTurn(client, event.turnId);
  const existing = await client.query<LifecycleEventRow>(READ_IDEMPOTENT_SQL, [
    event.turnId,
    event.idempotencyKey,
  ]);
  if (existing.rows[0]) return resolveRetry(readEvent(existing.rows[0]), event);
  const previous = tail
    ? undefined
    : (await client.query<LifecycleEventRow>(READ_LAST_EVENT_SQL, [event.turnId])).rows[0];
  const previousType = tail?.type ?? (previous ? readEvent(previous).type : undefined);
  if (previousType && isTerminalLifecycleEventType(previousType)) {
    throw new EventStoreError(
      "terminal_stream",
      `Turn ${event.turnId} already has terminal lifecycle evidence`,
    );
  }
  const last = Number(tail?.sequence ?? previous?.sequence ?? 0);
  if (event.sequence !== last + 1) {
    throw new EventStoreError("sequence_gap", `Expected sequence ${last + 1}`);
  }
  const inserted = await insertEvent(client, event);
  const row = inserted.rows[0];
  if (!row)
    throw new EventStoreError(
      "corrupt_event_stream",
      "Lifecycle insert returned no event",
    );
  const saved = readEvent(row);
  insertedTails.set(event.turnId, saved);
  return saved;
}

type DeliveryEntry = ReturnType<typeof transitionWorkerDelivery>["entries"][number];

function retainedFinal(entry: DeliveryEntry) {
  return entry.state === "retained" && entry.kind === "result" && entry.messageId === "final" &&
    entry.childTurnId === entry.workerId + "_1" && entry.content.length <= 4096;
}

// A deferred nested write may arrive after its owner published. A later
// follow-up, Stop or replaced execution claim cannot inherit the old route.
async function currentReportOwner(tx: SqlClient, turn: string, attempt: string, owner: DeliveryEntry) {
  const result = await tx.query(`SELECT 1 FROM hosted_workers w
    JOIN canonical_turn_admissions a ON a.turn_id=w.turn_id AND a.run_attempt_id=w.attempt_id
      AND a.execution_claim_id=w.claim_id AND a.session_id=w.session_id
      AND a.thread_id=w.thread_id AND a.workspace_id=w.workspace_id
    JOIN sessions s ON s.id=a.session_id AND s.user_id::text=w.user_id AND s.thread_id=w.thread_id
      AND s.workspace_id::text=w.workspace_id AND s.current_turn_id=a.turn_id AND s.active_run_id=a.run_id
    WHERE w.turn_id=$1 AND w.attempt_id=$2 AND w.worker_id=$3 AND w.worker_id || '_' || w.generation=$4
      AND w.state IN ('ready','checkout_required','non_resumable')
      AND a.execution_state='running' AND a.admission_state='admitted'
      AND NOT EXISTS (SELECT 1 FROM canonical_lifecycle_events e
        WHERE e.turn_id=$1 AND e.run_attempt_id=$2 AND e.thread_id=w.thread_id
          AND e.event_type='delegation.observed' AND e.event_json->'payload'->>'delegationId'=$3
          AND e.event_json->'payload'->>'childTurnId'=$4
          AND e.event_json->'payload'->>'status' IN ('failed','interrupted'))
    FOR UPDATE OF w`, [turn, attempt, owner.workerId, owner.childTurnId]);
  return result.rowCount === 1;
}

async function updateDelivery(tx: SqlClient, turn: string, attempt: string, command: Parameters<WorkerDeliveryStore>[1] | null, completing = false) {
  const { rows } = await tx.query(`SELECT entries FROM private_worker_deliveries
    WHERE turn_id=$1 AND run_attempt_id=$2 FOR UPDATE`, [turn, attempt]);
  const saved = rows[0]?.entries ?? [];
  const { entries, messages, canComplete } = transitionWorkerDelivery(saved, command);
  // Only a child that explicitly closed its inbox before parent settlement can
  // retire an unsent message. Never waive an uncertain provider dispatch.
  if (completing && !canComplete)
    throw new Error("Parent cannot complete with unconfirmed worker deliveries");
  // Only a new direct final can advance a checkpoint. Save the verified
  // child IDs with it so a delayed retain needs no second copy of the body.
  if (command?.type === "enqueue" && messages[0]?.kind === "result" && messages[0].messageId === "final") {
    if (!command.stageReport) throw new Error("Worker final must be staged");
    const nested = await commitWorkerReport(tx, turn, attempt, messages[0]);
    if (nested.length) {
      const owner = entries.at(-1)!;
      owner.nestedReports = nested;
      for (const entry of entries) {
        if (retainedFinal(entry) && nested.includes(entry.workerId)) entry.state = "staged";
      }
    }
  }
  if (command?.type === "retain") {
    const child = entries.find(entry => retainedFinal(entry) && entry.workerId === command.message.workerId &&
      entry.childTurnId === command.message.childTurnId);
    if (child) {
      const owner = entries.find(entry => entry.kind === "result" && entry.messageId === "final" &&
        entry.nestedReports?.includes(child.workerId));
      if (owner && await currentReportOwner(tx, turn, attempt, owner)) child.state = "staged";
    }
  }
  if (entries.length) {
    const args = [turn, attempt, JSON.stringify(entries)];
    await tx.query(rows.length
      ? "UPDATE private_worker_deliveries SET entries=$3::jsonb WHERE turn_id=$1 AND run_attempt_id=$2"
      : "INSERT INTO private_worker_deliveries(turn_id,run_attempt_id,entries) VALUES ($1,$2,$3::jsonb)", args);
  }
  return messages;
}

/** Acquire before session and admission row locks for this turn. */
export async function lockCanonicalLifecycleTurn(
  client: SqlClient,
  turnId: string,
): Promise<void> {
  await client.query(LOCK_TURN_STREAM_SQL, [turnId]);
}

async function insertEvent(
  client: SqlClient,
  event: LifecycleEvent,
): Promise<SqlQueryResult<LifecycleEventRow>> {
  try {
    return await client.query<LifecycleEventRow>(INSERT_SQL, [
      event.eventId,
      event.threadId,
      event.turnId,
      event.runAttemptId,
      event.sequence,
      event.idempotencyKey,
      event.type,
      JSON.stringify(event),
      event.schemaVersion,
      event.createdAt,
    ]);
  } catch (error) {
    throw mapInsertError(error);
  }
}

function mapInsertError(error: unknown): Error {
  const constraint = readConstraint(error);
  if (constraint === "canonical_lifecycle_events_pkey") {
    return new EventStoreError(
      "event_id_conflict",
      "Lifecycle event ID already exists",
    );
  }
  if (constraint === "canonical_lifecycle_events_turn_sequence_idx") {
    return new EventStoreError(
      "sequence_gap",
      "Lifecycle sequence already exists",
    );
  }
  if (constraint === "canonical_lifecycle_events_turn_idempotency_idx") {
    return new EventStoreError(
      "idempotency_conflict",
      "Lifecycle idempotency key already exists",
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

function readConstraint(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  return error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
    ? error.constraint
    : null;
}

function resolveRetry(
  existing: LifecycleEvent,
  incoming: LifecycleEvent,
): LifecycleEvent {
  if (
    createStableEventFingerprint(existing) !==
    createStableEventFingerprint(incoming)
  ) {
    throw new EventStoreError(
      "idempotency_conflict",
      "Lifecycle idempotency conflict",
    );
  }
  return existing;
}

function readEvent(row: LifecycleEventRow): LifecycleEvent {
  const value =
    typeof row.event_json === "string"
      ? JSON.parse(row.event_json)
      : row.event_json;
  return LifecycleEventSchema.parse(value);
}

function validateReplay(input: ReplayLifecycleEventsInput): void {
  if (
    !Number.isSafeInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 1_000
  ) {
    throw new EventStoreError(
      "invalid_replay_limit",
      "Invalid lifecycle replay limit",
    );
  }
  if (
    input.afterSequence !== null &&
    (!Number.isSafeInteger(input.afterSequence) || input.afterSequence < 0)
  ) {
    throw new EventStoreError(
      "cursor_not_found",
      "Invalid lifecycle replay sequence",
    );
  }
}

const LOCK_TURN_STREAM_SQL = `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`;
const READ_IDEMPOTENT_SQL = `SELECT event_json, sequence FROM canonical_lifecycle_events WHERE turn_id = $1 AND idempotency_key = $2`;
const READ_LAST_EVENT_SQL = `SELECT event_json, sequence FROM canonical_lifecycle_events WHERE turn_id = $1 ORDER BY sequence DESC LIMIT 1 FOR UPDATE`;
const INSERT_SQL = `INSERT INTO canonical_lifecycle_events (event_id, thread_id, turn_id, run_attempt_id, sequence, idempotency_key, event_type, event_json, schema_version, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING event_json, sequence`;

function isTerminalLifecycleEventType(type: LifecycleEvent["type"]): boolean {
  return type === "turn.completed" || type === "turn.failed" || type === "turn.interrupted";
}
const REPLAY_SQL = `SELECT event_json, sequence FROM canonical_lifecycle_events WHERE turn_id = $1 AND sequence > $2 ORDER BY sequence ASC LIMIT $3`;
const REPLAY_STARTS_SQL = `
  SELECT stream.turn_id, page.event_json, page.sequence
  FROM jsonb_array_elements_text($1::jsonb) AS stream(turn_id)
  CROSS JOIN LATERAL (
    SELECT event_json, sequence FROM canonical_lifecycle_events
    WHERE turn_id = stream.turn_id AND sequence > 0
    ORDER BY sequence ASC LIMIT $2
  ) AS page
  ORDER BY stream.turn_id, page.sequence`;
// JSONB text is a transport bound, not the canonical page size. Always return
// the first row so LifecycleReplayPage can measure it exactly and report an
// oversized event without advancing the cursor. Later rows may form a shorter
// prefix if PostgreSQL's representation occupies more bytes.
const REPLAY_BOUNDED_SQL = `
  SELECT event_json, sequence
  FROM (
    SELECT event_json, sequence,
      row_number() OVER (ORDER BY sequence) AS position,
      sum(octet_length(convert_to(event_json::text, 'UTF8'))) OVER (ORDER BY sequence) AS total_bytes
    FROM (${REPLAY_SQL}) AS candidates
  ) AS measured
  WHERE position = 1 OR total_bytes <= $4::bigint
  ORDER BY sequence ASC`;

const READ_ADMISSION_FOR_EVENT_SQL = `SELECT session_id, thread_id, turn_id, run_attempt_id, run_id, revision_of_turn_id, admission_state FROM canonical_turn_admissions WHERE turn_id = $1`;
const READ_ACCEPTED_THREAD_INPUT_SQL = `SELECT input.id, input.session_id, input.user_id, input.workspace_id, input.content_json FROM thread_inputs input JOIN sessions session ON session.id = input.session_id JOIN canonical_turn_admissions admission ON admission.session_id = input.session_id WHERE input.id = $1 AND input.session_id = $2 AND input.thread_id = $3 AND input.client_input_id = $6 AND session.thread_id = $3 AND session.workspace_id = input.workspace_id AND session.user_id = input.user_id AND admission.turn_id = $4 AND admission.run_attempt_id = $5 AND admission.admission_state = 'admitted' AND (input.delivery = 'queue' OR (input.delivery = 'steer' AND input.target_turn_id = $4 AND input.target_run_attempt_id = $5)) AND input.state IN ('pending','consuming','consumed') AND (input.accepted_sequence IS NULL OR input.accepted_sequence = $7) FOR UPDATE OF input`;
const PROJECT_ACCEPTED_THREAD_INPUT_SQL = `UPDATE thread_inputs SET state = 'consuming', accepted_sequence = $3, receipt_json = $4::jsonb, version = version + 1, updated_at = now() WHERE session_id = $1 AND id = $2 AND accepted_sequence IS NULL RETURNING id`;
const READ_ACCEPTED_THREAD_INPUT_SEQUENCE_SQL = `SELECT accepted_sequence FROM thread_inputs WHERE session_id = $1 AND id = $2`;
const READ_APPLIED_THREAD_INPUT_SEQUENCE_SQL = `SELECT accepted_sequence, applied_sequence FROM thread_inputs WHERE session_id = $1 AND id = $2`;
const INCREMENT_THREAD_INPUT_REVISION_SQL = `UPDATE thread_input_state SET revision = revision + 1, updated_at = now() WHERE session_id = $1 AND thread_id = $2`;
const READ_UNDELIVERED_THREAD_INPUTS_SQL = `SELECT id, accepted_sequence FROM thread_inputs WHERE session_id = $1 AND delivery = 'steer' AND target_turn_id = $2 AND target_run_attempt_id = $3 AND state = 'consuming' AND accepted_sequence IS NOT NULL AND applied_sequence IS NULL FOR UPDATE`;
const MARK_THREAD_INPUT_UNDELIVERED_SQL = `UPDATE thread_inputs SET receipt_json = $3::jsonb, version = version + 1, updated_at = now() WHERE session_id = $1 AND id = $2 AND state = 'consuming' AND accepted_sequence IS NOT NULL AND applied_sequence IS NULL RETURNING id`;
const PROJECT_APPLIED_THREAD_INPUT_SQL = `UPDATE thread_inputs SET state = 'consumed', applied_sequence = $4, model_step = $5, context_revision = $6, receipt_json = $7::jsonb, version = version + 1, consumed_at = now(), updated_at = now() WHERE session_id = $1 AND id = $2 AND accepted_sequence = $3 AND applied_sequence IS NULL AND state = 'consuming' RETURNING id`;
const READ_SESSION_BY_THREAD_SQL = `SELECT id AS session_id, last_sequence FROM sessions WHERE id = $1 AND thread_id = $2`;
const INSERT_ASSISTANT_ITEM_SQL = `INSERT INTO messages (session_id, run_id, canonical_turn_id, canonical_run_attempt_id, canonical_item_id, canonical_phase, role, dedupe_key, created_at) VALUES ($1,$2,$3,$4,$5,$6,'assistant',$7,now()) ON CONFLICT (session_id, canonical_turn_id, canonical_run_attempt_id, canonical_item_id, canonical_phase) WHERE canonical_turn_id IS NOT NULL AND canonical_run_attempt_id IS NOT NULL AND canonical_item_id IS NOT NULL AND canonical_phase IS NOT NULL DO NOTHING RETURNING id AS message_id`;
const READ_ASSISTANT_ITEM_SQL = `SELECT id AS message_id FROM messages WHERE session_id = $1 AND canonical_turn_id = $2 AND canonical_run_attempt_id = $3 AND canonical_item_id = $4 AND canonical_phase = $5`;
const READ_PROJECTED_EVENT_PART_SQL = `SELECT id FROM message_parts WHERE source_event_id = $1`;
const ALLOCATE_SESSION_SEQUENCE_SQL = `UPDATE sessions SET last_sequence = last_sequence + 1, updated_at = now() WHERE id = $1 RETURNING last_sequence`;
const INSERT_ASSISTANT_DELTA_PART_SQL = `INSERT INTO message_parts (session_id, message_id, run_id, part_type, session_sequence, content_json, source_event_id, created_at) VALUES ($1,$2,$3,'text',$4,$5::jsonb,$6,$7)`;
const READ_ACTIVE_TURN_SQL = `SELECT s.active_run_id, s.current_turn_id AS latest_turn_id FROM sessions s WHERE s.id = $1 FOR UPDATE`;
const SETTLE_RUN_STATUS_SQL = `UPDATE runs SET status = $3, completed_at = $4, updated_at = now() WHERE id = $1 AND session_id = $2 AND NOT EXISTS (SELECT 1 FROM canonical_turn_admissions later JOIN canonical_turn_admissions settled ON settled.turn_id = $5 WHERE later.session_id = settled.session_id AND later.run_id = $1 AND later.admission_order > settled.admission_order)`;
const SETTLE_ACTIVE_SESSION_SQL = `UPDATE sessions SET status = $3, active_run_id = NULL, updated_at = $4 WHERE id = $1 AND active_run_id = $2 AND current_turn_id = $5`;
const SETTLE_ADMISSION_EXECUTION_SQL = `UPDATE canonical_turn_admissions SET execution_state = 'settled' WHERE turn_id = $1 AND admission_state = 'admitted'`;
const PAUSE_THREAD_INPUT_QUEUE_SQL = `UPDATE thread_input_state SET paused = TRUE, pause_reason = $3, revision = revision + 1, updated_at = now() WHERE session_id = $1 AND thread_id = $2`;
