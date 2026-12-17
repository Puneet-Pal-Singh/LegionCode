import {
  HarnessPersistenceError,
  StoredHarnessAttachmentSchema,
  StoredHarnessSelectionSchema,
  assertEventScope,
  assertHarnessOrigin,
  assertHarnessSelection,
  assertLearnedExternalTurn,
  createStableEventFingerprint,
  fingerprintHarnessObservation,
  harnessSelectionFingerprint,
  validateHarnessObservation,
  type HarnessObservationAck,
  type HarnessObservationCommit,
  type StoredHarnessAttachment,
  type StoredHarnessBinding,
  type StoredHarnessSelection,
} from "@repo/event-store";
import {
  HarnessSelectionSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import {
  LifecycleEventSchema,
  type LifecycleEvent,
} from "@repo/platform-protocol/lifecycle";
import { z } from "zod";
import {
  PostgresLifecycleEventStore,
  lockCanonicalLifecycleTurn,
} from "../lifecycle-events/PostgresLifecycleEventStore.js";
import type { SqlClient } from "../sql.js";

export interface HostedObservationOwner {
  readonly claimId: string;
  readonly checkoutId: string;
  readonly snapshotId: string;
  readonly filesystemRoot: string;
  readonly secureSessionId: string;
  readonly leaseId: string;
  readonly sandboxId: string;
  readonly generation: number;
  readonly executionDomainDigest: string;
  readonly attachment: StoredHarnessAttachment;
  readonly startEventId: string;
  readonly producerId: string;
}

type ObservationIdentity = Omit<HarnessObservationCommit, "events">;
const ReceiptEventIds = z.array(z.string().min(1).max(4096)).max(1000);
const recoveryLimit = 10_000;
const recoveryByteLimit = 8 * 1024 * 1024;
const recoveryFactKinds = z.enum([
  "approval_requested",
  "user_input_requested",
  "external_terminal",
  "quiescence",
]);

interface ReceiptRow extends Record<string, unknown> {
  readonly sequence: string | number;
  readonly observation_fingerprint: string;
  readonly event_ids_json: unknown;
  readonly recovery_observation_json: unknown;
  readonly consumed: boolean;
}

interface LockedObservationOwner {
  readonly binding: StoredHarnessBinding;
  readonly executionState: "running" | "recovery_required" | "settled";
  readonly checkoutState: "active" | "settled" | "failed";
  readonly start: LifecycleEvent;
}

/** Storage for an already authenticated bridge and its original admitted checkout.
 * The caller supplies the frozen owner from the trusted execution route, never
 * from an observation frame or a fresh lookup of today's placement.
 */
export class PostgresHarnessObservationRepository {
  private readonly owner: HostedObservationOwner;

  constructor(private readonly client: SqlClient, owner: HostedObservationOwner) {
    this.owner = Object.freeze({
      ...owner,
      attachment: Object.freeze(StoredHarnessAttachmentSchema.parse(owner.attachment)),
    });
  }

  async lookup(
    input: ObservationIdentity,
    recoveryObservationJson: string | null,
  ): Promise<HarnessObservationAck | null> {
    return await this.write({ ...structuredClone(input), events: [] }, recoveryObservationJson, false);
  }

  async append(
    input: HarnessObservationCommit,
    recoveryObservationJson: string | null,
  ): Promise<HarnessObservationAck> {
    const result = await this.write(structuredClone(input), recoveryObservationJson, true);
    if (!result) invalid("corrupt", "Observation append returned no receipt");
    return result;
  }

  private async write(
    input: HarnessObservationCommit,
    recoveryObservationJson: string | null,
    append: boolean,
  ): Promise<HarnessObservationAck | null> {
    validateHarnessObservation(input);
    if (recoveryObservationJson !== null) {
      const recovery = parseRecoveryFact(recoveryObservationJson);
      if (await fingerprintHarnessObservation(recovery) !== input.observationFingerprint)
        invalid("observation_conflict", "Private recovery evidence differs from the observation fingerprint");
    }
    const { selection, origin, sequence } = input;
    return await this.withOwner(selection, origin, async (tx, { binding, executionState, checkoutState, start }) => {
      const last = binding.lastObservationSequence;
      const receipt = await tx.query<{
        observation_fingerprint: string;
        event_ids_json: unknown;
        recovery_observation_json: unknown;
        recovery_classified: boolean;
      }>(
        `SELECT observation_fingerprint,event_ids_json,recovery_observation_json,recovery_classified FROM harness_observation_receipts
          WHERE turn_id=$1 AND process_generation=$2 AND sequence=$3`,
        [selection.turnId, origin.processGeneration, sequence],
      );
      const prior = receipt.rows[0];
      if (prior) {
        if (prior.observation_fingerprint !== input.observationFingerprint)
          invalid("observation_conflict", "Observation sequence contains different evidence");
        if (!prior.recovery_classified)
          invalid("corrupt", "Observation receipt predates private recovery evidence");
        if (createStableEventFingerprint(json(prior.recovery_observation_json)) !==
            createStableEventFingerprint(json(recoveryObservationJson)))
          invalid("observation_conflict", "Observation recovery evidence differs from its receipt");
        if (sequence > last) invalid("corrupt", "Receipt exceeds the committed observation sequence");
        const eventIds = ReceiptEventIds.parse(json(prior.event_ids_json));
        const events = await readReceiptEvents(tx, selection.turnId, eventIds);
        events.forEach((event) => this.assertProducer(selection, event));
        if (append && createStableEventFingerprint(events) !== createStableEventFingerprint(input.events))
          invalid("observation_conflict", "Observation draft differs from committed canonical events");
        return { sequence, eventIds, duplicate: true };
      }
      // An exact earlier frame can lack the external Turn that a later frame
      // learned. The current binding restricts new frames, not that receipt.
      assertLearnedExternalTurn(binding, input.learnedExternalTurnId);
      if (!append) return null;
      if (executionState === "settled" || checkoutState !== "active")
        invalid("stale_origin", "Original attempt is already settled");
      if (sequence !== last + 1) invalid("sequence_gap", "Harness observation sequence has a gap");

      const tail = await tx.query<{ sequence: string | number; event_type: string }>(
        `SELECT sequence,event_type FROM canonical_lifecycle_events
          WHERE turn_id=$1 ORDER BY sequence DESC LIMIT 1`,
        [selection.turnId],
      );
      const lastEvent = tail.rows[0];
      if (!lastEvent) invalid("corrupt", "Missing canonical observation history");
      const canonicalSequence = Number(lastEvent.sequence);
      if (!Number.isSafeInteger(canonicalSequence) || canonicalSequence < start.sequence)
        invalid("corrupt", "Canonical observation history is incomplete");
      if (["turn.completed", "turn.failed", "turn.interrupted"].includes(lastEvent.event_type))
        invalid("stale_origin", "Original lifecycle is already terminal");
      input.events.forEach((event, index) => {
        this.assertProducer(selection, event);
        if (event.sequence !== canonicalSequence + index + 1)
          invalid("sequence_gap", "Observation events do not advance canonical history");
      });
      // The canonical writer's nested transaction is a savepoint on this
      // connection. Receipt and projection failures roll back both writes.
      const written = await new PostgresLifecycleEventStore(tx).appendBatch(input.events);
      const eventIds = written.map((event) => event.eventId);
      await tx.query(
        `INSERT INTO harness_observation_receipts
          (turn_id,process_generation,sequence,observation_fingerprint,event_ids_json,recovery_observation_json,recovery_classified)
          VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,TRUE)`,
        [selection.turnId, origin.processGeneration, sequence, input.observationFingerprint,
          JSON.stringify(eventIds), recoveryObservationJson],
      );
      const updated = await tx.query(
        `UPDATE harness_bindings SET last_observation_sequence=$2,external_turn_id=COALESCE(external_turn_id,$3)
          WHERE turn_id=$1 AND last_observation_sequence=$4 RETURNING turn_id`,
        [selection.turnId, sequence, input.learnedExternalTurnId ?? null, last],
      );
      if (updated.rowCount !== 1) invalid("stale_origin", "Observation owner changed before commit");
      return { sequence, eventIds, duplicate: false };
    });
  }

  async readRecovery(
    requestedSelection: StoredHarnessSelection,
    requestedOrigin: StoredHarnessAttachment,
  ) {
    const selection = StoredHarnessSelectionSchema.parse(requestedSelection);
    const origin = StoredHarnessAttachmentSchema.parse(requestedOrigin);
    return await this.withOwner(selection, origin, async (tx, { binding }) => {
      const scope = [selection.turnId, origin.processGeneration] as const;
      const summary = await tx.query<{
        total: number | string;
        unclassified: number | string;
        first: number | string | null;
        last: number | string | null;
      }>(
        `SELECT count(*) AS total,count(*) FILTER (WHERE NOT recovery_classified) AS unclassified,
          min(sequence) AS first,max(sequence) AS last
          FROM harness_observation_receipts WHERE turn_id=$1 AND process_generation=$2`,
        scope,
      );
      const coverage = summary.rows[0];
      const committed = binding.lastObservationSequence;
      if (!coverage || Number(coverage.total) !== committed ||
          (committed > 0 && (Number(coverage.first) !== 1 || Number(coverage.last) !== committed)))
        invalid("corrupt", "Observation receipt coverage is incomplete");
      if (Number(coverage.unclassified) !== 0)
        invalid("corrupt", "Recovery contains observations with unclassified private evidence");
      const events = await tx.query<{ event_id: string; sequence: number | string; event_json: unknown }>(
        `SELECT event_id,sequence,
          CASE WHEN sum(octet_length(event_json::text)) OVER () <= $3 THEN event_json END AS event_json
          FROM (SELECT event_id,sequence,event_json FROM canonical_lifecycle_events
            WHERE turn_id=$1 ORDER BY sequence LIMIT $2) history ORDER BY sequence`,
        [selection.turnId, recoveryLimit + 1, recoveryByteLimit],
      );
      if (events.rows.length > recoveryLimit)
        invalid("corrupt", "Canonical recovery exceeds its history window");
      const lifecycleEvents = events.rows.map((row, index) => {
        if (row.event_json === null)
          invalid("corrupt", "Canonical recovery exceeds its byte limit");
        const event = LifecycleEventSchema.parse(json(row.event_json));
        assertEventScope(selection, event);
        if (event.eventId !== row.event_id || event.sequence !== index + 1 || event.sequence !== Number(row.sequence))
          invalid("corrupt", "Canonical recovery has a sequence or identity gap");
        return event;
      });
      const receipts = await tx.query<ReceiptRow>(
        `SELECT r.sequence,r.observation_fingerprint,
          CASE WHEN sum(octet_length(r.recovery_observation_json::text) +
            octet_length(r.event_ids_json::text)) OVER () <= $4 THEN r.event_ids_json END AS event_ids_json,
          CASE WHEN sum(octet_length(r.recovery_observation_json::text) +
            octet_length(r.event_ids_json::text)) OVER () <= $4 THEN r.recovery_observation_json END
            AS recovery_observation_json,
          EXISTS(SELECT 1 FROM harness_reply_claims c WHERE c.turn_id=r.turn_id
            AND c.process_generation=r.process_generation AND c.request_sequence=r.sequence) AS consumed
          FROM (SELECT turn_id,process_generation,sequence,observation_fingerprint,event_ids_json,recovery_observation_json
            FROM harness_observation_receipts WHERE turn_id=$1 AND process_generation=$2
            AND recovery_observation_json IS NOT NULL ORDER BY sequence LIMIT $3) r ORDER BY r.sequence`,
        [...scope, recoveryLimit + 1, recoveryByteLimit],
      );
      if (receipts.rows.length > recoveryLimit)
        invalid("corrupt", "Private recovery exceeds its receipt window");
      const eventsById = new Map<string, LifecycleEvent>(lifecycleEvents.map((event) => [event.eventId, event]));
      return {
        lifecycleEvents,
        lastSequence: committed,
        externalTurnId: binding.externalTurnId,
        receipts: receipts.rows.map((row) => {
          if (row.recovery_observation_json === null)
            invalid("corrupt", "Private recovery exceeds its byte limit");
          const eventIds = ReceiptEventIds.parse(json(row.event_ids_json));
          let previousSequence = 0;
          for (const id of eventIds) {
            const event = eventsById.get(id);
            if (!event || event.sequence <= previousSequence)
              invalid("corrupt", "Private recovery references different canonical events");
            this.assertProducer(selection, event);
            previousSequence = event.sequence;
          }
          return {
            sequence: Number(row.sequence),
            fingerprint: row.observation_fingerprint,
            eventIds,
            observation: json(row.recovery_observation_json),
            consumed: row.consumed,
          };
        }),
      };
    });
  }

  private async withOwner<T>(
    selection: StoredHarnessSelection,
    origin: StoredHarnessAttachment,
    action: (tx: SqlClient, checked: LockedObservationOwner) => Promise<T>,
  ): Promise<T> {
    const { owner } = this;
    assertHarnessOrigin(owner.attachment, origin);
    return await this.client.transaction(async (tx) => {
      // The canonical writer takes this turn lock before the session. Admission
      // and claims lock the session before the admission row.
      await lockCanonicalLifecycleTurn(tx, selection.turnId);
      const session = await tx.query(
        "SELECT id FROM sessions WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [selection.sessionId, selection.userId],
      );
      if (session.rowCount !== 1) invalid("admission_required", "Owned session was not found");
      const admission = await tx.query<{ execution_state: string }>(
        `SELECT execution_state FROM canonical_turn_admissions
          WHERE turn_id=$1 AND run_attempt_id=$2 AND session_id=$3 AND run_id=$4
          AND workspace_id=$5 AND thread_id=$6 AND execution_claim_id=$7
          AND admission_state='admitted' FOR UPDATE`,
        [selection.turnId, selection.runAttemptId, selection.sessionId, selection.runId,
          selection.workspaceId, selection.threadId, owner.claimId],
      );
      const executionState = admission.rows[0]?.execution_state;
      if (executionState !== "running" && executionState !== "recovery_required" && executionState !== "settled")
        invalid("stale_origin", "Original execution claim is unavailable");
      const checkout = await tx.query<{ status: string }>(
        `SELECT status FROM task_checkouts WHERE checkout_id=$1 AND workspace_id=$2
          AND thread_id=$3 AND turn_id=$4 AND run_attempt_id=$5 AND snapshot_id=$6
          AND secure_session_id=$7 AND lease_id=$8 AND sandbox_id=$9 AND generation=$10
          AND issuance_state='ready' AND execution_domain_digest=$11 AND filesystem_root=$12
          AND execution_domain_json->>'domain'='delegated_harness' FOR SHARE`,
        [owner.checkoutId, workspaceIdFromExternalId(selection.workspaceId), selection.threadId, selection.turnId,
          selection.runAttemptId, owner.snapshotId, owner.secureSessionId, owner.leaseId,
          owner.sandboxId, owner.generation, owner.executionDomainDigest, owner.filesystemRoot],
      );
      const checkoutState = checkout.rows[0]?.status;
      if (checkoutState !== "active" && checkoutState !== "settled" && checkoutState !== "failed")
        invalid("stale_origin", "Original checkout is unavailable");
      const starts = await tx.query<{ event_json: unknown }>(
        `SELECT event_json FROM canonical_lifecycle_events
          WHERE event_id=$1 AND turn_id=$2 AND event_type='turn.started'`,
        [owner.startEventId, selection.turnId],
      );
      const originalStart = starts.rows[0];
      if (starts.rows.length !== 1 || !originalStart)
        invalid("stale_origin", "Original runtime start is unavailable");
      const start = LifecycleEventSchema.parse(json(originalStart.event_json));
      if (start.type !== "turn.started" || start.eventId !== owner.startEventId)
        invalid("corrupt", "Canonical start index is invalid");
      this.assertProducer(selection, start);
      const bindingResult = await tx.query<{
        selection_json: unknown;
        selection_fingerprint: string;
        attachment_json: unknown;
        origin_json: unknown;
        external_turn_id: string | null;
        last_observation_sequence: string | number;
      }>(
        `SELECT b.selection_json,b.selection_fingerprint,b.attachment_json,b.external_turn_id,
          b.last_observation_sequence,g.origin_json FROM harness_bindings b
          JOIN harness_process_generations g ON g.turn_id=b.turn_id AND g.process_generation=$4
          WHERE b.turn_id=$1 AND b.run_attempt_id=$2 AND b.user_id=$3 FOR UPDATE OF b`,
        [selection.turnId, selection.runAttemptId, selection.userId, origin.processGeneration],
      );
      const row = bindingResult.rows[0];
      if (!row) invalid("stale_origin", "Original attachment is unavailable");
      const stored = StoredHarnessSelectionSchema.parse(json(row.selection_json));
      if (row.selection_fingerprint !== harnessSelectionFingerprint(stored))
        invalid("corrupt", "Stored harness selection fingerprint is invalid");
      assertHarnessSelection(stored, selection);
      const admittedSelection = HarnessSelectionSchema.parse(json(stored.selectionJson));
      if (
        admittedSelection.userId !== userIdFromExternalId(selection.userId) ||
        admittedSelection.workspaceId !== workspaceIdFromExternalId(selection.workspaceId) ||
        admittedSelection.threadId !== selection.threadId ||
        admittedSelection.runId !== selection.runId ||
        admittedSelection.turnId !== selection.turnId ||
        admittedSelection.runAttemptId !== selection.runAttemptId ||
        admittedSelection.instanceId !== origin.instanceId ||
        admittedSelection.authOwnerGeneration !== origin.authOwnerGeneration
      )
        invalid("stale_origin", "Attachment does not match the frozen harness selection");
      const attachment = row.attachment_json === null
        ? null
        : StoredHarnessAttachmentSchema.parse(json(row.attachment_json));
      assertHarnessOrigin(attachment, origin);
      assertHarnessOrigin(StoredHarnessAttachmentSchema.parse(json(row.origin_json)), origin);
      const last = Number(row.last_observation_sequence);
      if (!Number.isSafeInteger(last) || last < 0)
        invalid("corrupt", "Stored observation sequence is invalid");
      return action(tx, {
        binding: {
          selection: stored, attachment, externalTurnId: row.external_turn_id,
          lastObservationSequence: last,
        },
        executionState,
        checkoutState,
        start,
      });
    });
  }

  private assertProducer(selection: StoredHarnessSelection, event: LifecycleEvent): void {
    assertEventScope(selection, event);
    if (event.producer.id !== this.owner.producerId)
      invalid("binding_conflict", "Canonical event producer does not match the original owner");
  }
}

function parseRecoveryFact(value: string): unknown {
  if (new TextEncoder().encode(value).byteLength > recoveryByteLimit)
    invalid("observation_conflict", "Private recovery evidence exceeds its byte limit");
  const raw = json(value);
  const parsed = z.object({ payload: z.object({ kind: recoveryFactKinds }) }).safeParse(raw);
  if (!parsed.success) invalid("observation_conflict", "Unsupported private recovery evidence");
  return raw;
}

async function readReceiptEvents(tx: SqlClient, turnId: string, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const result = await tx.query<{ event_id: string; sequence: number | string; event_json: unknown }>(
    `SELECT event_id,sequence,event_json FROM canonical_lifecycle_events
      WHERE turn_id=$1 AND event_id=ANY($2::text[]) ORDER BY sequence`,
    [turnId, [...ids]],
  );
  if (result.rows.length !== ids.length)
    invalid("corrupt", "Observation receipt references missing canonical events");
  return result.rows.map((row, index) => {
    const event = LifecycleEventSchema.parse(json(row.event_json));
    if (event.eventId !== row.event_id || event.eventId !== ids[index] || event.sequence !== Number(row.sequence))
      invalid("corrupt", "Observation receipt references different canonical events");
    return event;
  });
}

function json(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) as unknown : value;
}

function invalid(code: ConstructorParameters<typeof HarnessPersistenceError>[0], message: string): never {
  throw new HarnessPersistenceError(code, message);
}
