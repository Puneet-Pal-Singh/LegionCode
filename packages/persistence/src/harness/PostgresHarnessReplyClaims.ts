import { lockCanonicalLifecycleTurn } from "../lifecycle-events/PostgresLifecycleEventStore.js";
import {
  HarnessObservationSchema,
  HarnessRequestOriginSchema,
  type HarnessObservation,
  type HarnessRequestOrigin,
  type HarnessSession,
} from "@repo/worker-protocol/private/harness";
import {
  LifecycleEventSchema,
  HarnessSelectionSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type LifecycleEvent,
} from "@repo/platform-protocol";
import {
  HarnessPersistenceError,
  StoredHarnessSelectionSchema,
  assertHarnessOrigin,
  assertHarnessSelection,
  createStableEventFingerprint,
  fingerprintHarnessObservation,
  rethrowHarnessCommitFailure,
  type StoredHarnessSelection,
} from "@repo/event-store";
import type { SqlClient, SqlRow } from "../sql.js";
import { PostgresHarnessBindingRepository } from "./PostgresHarnessBindingRepository.js";

type PendingRequest = Extract<
  HarnessObservation["payload"],
  { kind: "approval_requested" | "user_input_requested" }
>;
interface RecoveryReceipt extends SqlRow {
  sequence: string | number;
  observation_fingerprint: string;
  recovery_observation_json: unknown;
  event_ids_json: unknown;
  consumed: boolean;
}
/** Single-use reply claims for the canonical observation repository. All mutations
 * use the existing canonical writer on the caller's pinned SQL transaction. */
export class PostgresHarnessReplyClaims {
  readonly selection: StoredHarnessSelection;
  constructor(
    private readonly client: SqlClient,
    selection: StoredHarnessSelection,
  ) {
    this.selection = StoredHarnessSelectionSchema.parse(selection);
    const binding = HarnessSelectionSchema.parse(
      JSON.parse(this.selection.selectionJson),
    );
    if (
      binding.userId !== userIdFromExternalId(selection.userId) ||
      binding.workspaceId !==
        workspaceIdFromExternalId(selection.workspaceId) ||
      binding.turnId !== selection.turnId ||
      binding.runAttemptId !== selection.runAttemptId ||
      binding.threadId !== selection.threadId ||
      binding.runId !== selection.runId
    )
      reject("Frozen runtime binding identity mismatch");
  }
  async claimReply(
    value: HarnessRequestOrigin,
  ): Promise<"claimed" | "already_consumed"> {
    const origin = HarnessRequestOriginSchema.parse(value);
    try {
      return await this.client.transaction(async (tx) => {
        await lockCanonicalLifecycleTurn(tx, this.selection.turnId);
        // Recheck inside the reservation transaction: the coordinator's earlier
        // assertActive can race terminal settlement while awaiting this lock.
        const admission = await tx.query(
          `SELECT a.turn_id FROM canonical_turn_admissions a JOIN sessions s ON s.id=a.session_id
          WHERE a.turn_id=$1 AND a.run_attempt_id=$2 AND a.session_id::text=$3 AND a.run_id=$4
          AND a.thread_id=$5 AND a.workspace_id=$6 AND s.user_id::text=$7
          AND a.admission_state='admitted' AND a.execution_state IN ('running','recovery_required')
          AND a.execution_claim_id IS NOT NULL FOR UPDATE OF a`,
          [
            this.selection.turnId,
            this.selection.runAttemptId,
            this.selection.sessionId,
            this.selection.runId,
            this.selection.threadId,
            this.selection.workspaceId,
            this.selection.userId,
          ],
        );
        if (!admission.rows[0])
          throw new HarnessPersistenceError(
            "stale_origin",
            "Reply requires an unsettled claimed admission",
          );
        await this.active(tx, origin.session);
        const selected = HarnessSelectionSchema.parse(
          JSON.parse(this.selection.selectionJson),
        );
        if (origin.authOwnerGeneration !== selected.authOwnerGeneration)
          reject("Reply auth-owner generation mismatch");
        const rows = await tx.query<RecoveryReceipt>(
          `SELECT sequence,observation_fingerprint,recovery_observation_json,event_ids_json FROM harness_observation_receipts WHERE turn_id=$1 AND process_generation=$2 AND recovery_observation_json IS NOT NULL ORDER BY sequence LIMIT 10001`,
          [this.selection.turnId, origin.session.processGeneration],
        );
        if (rows.rows.length > 10000)
          reject("Reply lookup exceeds bounded fact window");
        const matches = rows.rows.filter((row) => {
          const observation = HarnessObservationSchema.parse(
            json(row.recovery_observation_json),
          );
          return (
            (observation.payload.kind === "approval_requested" ||
              observation.payload.kind === "user_input_requested") &&
            createStableEventFingerprint(observation.payload.replyTo) ===
              createStableEventFingerprint(origin)
          );
        });
        if (matches.length !== 1)
          reject("Reply origin is unknown or ambiguous");
        const row = matches[0]!;
        const observation = HarnessObservationSchema.parse(
          json(row.recovery_observation_json),
        );
        if (
          (await fingerprintHarnessObservation(observation)) !==
          row.observation_fingerprint
        )
          reject("Reply request fingerprint mismatch");
        const payload = observation.payload;
        if (
          payload.kind !== "approval_requested" &&
          payload.kind !== "user_input_requested"
        )
          reject("Reply request is not actionable");
        this.checkRequest(observation, payload);
        const refs = json(row.event_ids_json);
        if (!Array.isArray(refs) || !refs.every((x) => typeof x === "string"))
          reject("Reply canonical references malformed");
        const canonical = await tx.query<{ event_json: unknown }>(
          "SELECT event_json FROM canonical_lifecycle_events WHERE turn_id=$1 AND run_attempt_id=$2 AND event_id=ANY($3::text[])",
          [this.selection.turnId, this.selection.runAttemptId, refs],
        );
        if (
          !canonical.rows.some((r) =>
            requestMatches(
              payload,
              LifecycleEventSchema.parse(json(r.event_json)),
            ),
          )
        )
          reject("Reply canonical request missing");
        const inserted = await tx.query(
          `INSERT INTO harness_reply_claims(turn_id,process_generation,request_sequence,origin_json)
        VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(turn_id,process_generation,request_sequence) DO NOTHING RETURNING request_sequence`,
          [
            this.selection.turnId,
            origin.session.processGeneration,
            Number(row.sequence),
            JSON.stringify(origin),
          ],
        );
        return inserted.rows.length ? "claimed" : "already_consumed";
      });
    } catch (error) {
      rethrowHarnessCommitFailure(error);
    }
  }
  private async active(tx: SqlClient, session: HarnessSession) {
    const binding = await new PostgresHarnessBindingRepository(tx).read(
      this.selection,
    );
    if (!binding) reject("Harness binding is missing");
    assertHarnessSelection(binding.selection, this.selection);
    const selected = HarnessSelectionSchema.parse(
      JSON.parse(this.selection.selectionJson),
    );
    if (session.runAttemptId !== this.selection.runAttemptId)
      reject("Recovery attempt mismatch");
    assertHarnessOrigin(binding.attachment, {
      instanceId: session.instanceId,
      externalSessionId: session.externalSessionId,
      processGeneration: session.processGeneration,
      authOwnerGeneration: selected.authOwnerGeneration,
    });
    return binding;
  }
  private checkRequest(
    observation: HarnessObservation,
    payload: PendingRequest,
  ): void {
    const selected = HarnessSelectionSchema.parse(
      JSON.parse(this.selection.selectionJson),
    );
    if (
      !sameSession(payload.replyTo.session, observation.session) ||
      payload.replyTo.authOwnerGeneration !== selected.authOwnerGeneration
    )
      reject("Private request origin mismatch");
  }
}
function requestMatches(
  payload: PendingRequest,
  event: LifecycleEvent,
): boolean {
  return payload.kind === "approval_requested"
    ? event.type === "approval.requested" &&
        event.approvalId === payload.request.approvalId
    : event.type === "user_input.requested" &&
        event.requestId === payload.requestId;
}
function sameSession(a: HarnessSession, b: HarnessSession): boolean {
  return createStableEventFingerprint(a) === createStableEventFingerprint(b);
}
function json(value: unknown): unknown {
  return typeof value === "string" ? (JSON.parse(value) as unknown) : value;
}
function reject(message: string): never {
  throw new HarnessPersistenceError("corrupt", message);
}
