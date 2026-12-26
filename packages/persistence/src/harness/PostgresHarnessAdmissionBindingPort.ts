import { lockCanonicalLifecycleTurn } from "../lifecycle-events/PostgresLifecycleEventStore.js";
import {
  HarnessAdmissionSelectionSchema,
  HarnessSelectionSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type HarnessAdmissionSelection,
  type HarnessSelection,
} from "@repo/platform-protocol";
import {
  HarnessSessionSchema,
  type HarnessSession,
} from "@repo/worker-protocol/private/harness";
import {
  HarnessPersistenceError,
  assertHarnessSelection,
  createStableEventFingerprint,
  type StoredHarnessSelection,
} from "@repo/event-store";
import type { SqlClient, SqlRow } from "../sql.js";
import { PostgresHarnessBindingRepository } from "./PostgresHarnessBindingRepository.js";
import { PostgresHarnessControlPlaneRepository } from "./PostgresHarnessControlPlaneRepository.js";

type Principal = Omit<StoredHarnessSelection, "selectionJson"> & {
  environmentId: string;
};
interface AdmissionRow extends SqlRow {
  request_fingerprint: string | null;
  harness_admission_receipt_json: unknown;
  execution_state: string;
  execution_claim_id: string | null;
}
/** Structural implementation of the real Brain HarnessAdmissionBindingPort.
 * The existing admission, binding and canonical writer remain the sole authority. */
export class PostgresHarnessAdmissionBindingPort {
  constructor(private readonly client: SqlClient) {}
  async lookupImmutable(
    principal: Principal,
    expected: HarnessAdmissionSelection,
    admissionFingerprint: string,
  ): Promise<HarnessSelection | null> {
    return this.client.transaction(async (tx) => {
      await lockCanonicalLifecycleTurn(tx, principal.turnId);
      await this.receipt(tx, principal, expected, admissionFingerprint);
      const binding = await new PostgresHarnessBindingRepository(tx).read(
        principal,
      );
      if (!binding) return null;
      const selection = HarnessSelectionSchema.parse(
        JSON.parse(binding.selection.selectionJson),
      );
      assertHarnessSelection(binding.selection, envelope(principal, selection));
      this.validate(principal, selection, expected);
      return selection;
    });
  }
  async freezeAndClaim(input: {
    principal: Principal;
    selection: HarnessSelection;
    claimId: string;
    expectedSelection: HarnessAdmissionSelection;
    admissionFingerprint: string;
  }): Promise<"claimed" | "already_claimed" | "recovery_required" | "settled"> {
    const { principal } = input;
    const selection = HarnessSelectionSchema.parse(input.selection);
    const expected = HarnessAdmissionSelectionSchema.parse(
      input.expectedSelection,
    );
    this.validate(principal, selection, expected);
    return this.client.transaction(async (tx) => {
      await lockCanonicalLifecycleTurn(tx, principal.turnId);
      // Same session lock as selection CAS and canonical admission, before row locks.
      const session = await tx.query(
        "SELECT id FROM sessions WHERE id::text=$1 AND user_id::text=$2 AND workspace_id::text=$3 AND thread_id=$4 FOR UPDATE",
        [
          principal.sessionId,
          principal.userId,
          principal.workspaceId,
          principal.threadId,
        ],
      );
      if (!session.rows[0]) reject("Owned canonical conversation missing");
      await this.receipt(tx, principal, expected, input.admissionFingerprint);
      const repository = new PostgresHarnessBindingRepository(tx);
      const prior = await repository.read(principal);
      if (prior) {
        assertHarnessSelection(prior.selection, envelope(principal, selection));
        return (
          await repository.freezeAndClaim({
            selection: envelope(principal, selection),
            claimId: input.claimId,
          })
        ).status;
      }
      const current = await new PostgresHarnessControlPlaneRepository(tx).resolveAdmissionSelectionWithin(tx, {
        scope: { userId: principal.userId, workspaceId: principal.workspaceId, environmentId: principal.environmentId },
        expectedEnvironmentId: principal.environmentId,
        sessionId: principal.sessionId,
        threadId: principal.threadId,
        capture: expected,
      });
      if (!current.credential || current.credential.authOwnerGeneration !== selection.authOwnerGeneration)
        reject("Selected configured instance/account generation is unavailable");
      return (
        await repository.freezeAndClaim({
          selection: envelope(principal, selection),
          claimId: input.claimId,
        })
      ).status;
    });
  }
  async attach(input: {
    principal: Principal;
    selection: HarnessSelection;
    session: HarnessSession;
  }): Promise<void> {
    const session = HarnessSessionSchema.parse(input.session);
    const selection = HarnessSelectionSchema.parse(input.selection);
    const stored = envelope(input.principal, selection);
    if (
      session.runAttemptId !== selection.runAttemptId ||
      session.instanceId !== selection.instanceId
    )
      reject("Learned session does not match frozen attempt");
    await this.client.transaction(async (tx) => {
      await lockCanonicalLifecycleTurn(tx, input.principal.turnId);
      await this.active(tx, input.principal, selection);
      const repo = new PostgresHarnessBindingRepository(tx);
      const prior = await repo.read(input.principal);
      if (!prior) reject("Frozen binding missing");
      // A changed process generation requires an explicit recovery owner; ordinary
      // open must never silently replace an already attached private session.
      if (
        prior.attachment &&
        (prior.attachment.processGeneration !== session.processGeneration ||
          prior.attachment.externalSessionId !== session.externalSessionId)
      )
        reject("Session generation replacement requires explicit recovery");
      await repo.attach({
        selection: stored,
        origin: {
          instanceId: session.instanceId,
          externalSessionId: session.externalSessionId,
          processGeneration: session.processGeneration,
          authOwnerGeneration: selection.authOwnerGeneration,
        },
        expectedProcessGeneration: prior.attachment?.processGeneration ?? null,
      });
    });
  }
  async assertActive(
    principal: Principal,
    selection: HarnessSelection,
  ): Promise<void> {
    await this.client.transaction(async (tx) => {
      await lockCanonicalLifecycleTurn(tx, principal.turnId);
      await this.active(tx, principal, selection);
    });
  }
  private async active(
    tx: SqlClient,
    principal: Principal,
    selection: HarnessSelection,
  ) {
    const parsed = HarnessSelectionSchema.parse(selection);
    const row = await this.receipt(
      tx,
      principal,
      {
        environmentId: parsed.environmentId,
        selectionRevision: parsed.selectionRevision,
        selection: {
          harness: parsed.harness,
          instanceId: parsed.instanceId,
          connectionId: parsed.connectionId,
          modelId: parsed.modelId,
        },
      },
      undefined,
    );
    if (row.execution_state !== "running" || !row.execution_claim_id)
      reject("Attempt is fenced or no longer active");
    const binding = await new PostgresHarnessBindingRepository(tx).read(
      principal,
    );
    if (!binding) reject("Frozen binding missing");
    assertHarnessSelection(binding.selection, envelope(principal, parsed));
  }
  private async receipt(
    tx: SqlClient,
    p: Principal,
    expected: HarnessAdmissionSelection,
    fingerprint: string | undefined,
  ): Promise<AdmissionRow> {
    const capture = HarnessAdmissionSelectionSchema.parse(expected);
    if (capture.environmentId !== p.environmentId)
      reject("Admission environment mismatch");
    const rows = await tx.query<AdmissionRow>(
      `SELECT a.request_fingerprint,a.harness_admission_receipt_json,a.execution_state,a.execution_claim_id FROM canonical_turn_admissions a JOIN sessions s ON s.id=a.session_id
      WHERE a.turn_id=$1 AND a.run_attempt_id=$2 AND a.session_id::text=$3 AND a.run_id=$4 AND a.thread_id=$5 AND a.workspace_id=$6 AND s.user_id::text=$7 AND s.workspace_id::text=$6 AND s.thread_id=$5 AND a.admission_state='admitted' FOR UPDATE OF a`,
      [
        p.turnId,
        p.runAttemptId,
        p.sessionId,
        p.runId,
        p.threadId,
        p.workspaceId,
        p.userId,
      ],
    );
    const row = rows.rows[0];
    if (
      !row ||
      !row.request_fingerprint ||
      row.harness_admission_receipt_json == null
    )
      reject("Owned immutable admitted selection receipt missing");
    const receipt = json(row.harness_admission_receipt_json) as {
      capture: unknown;
      requestFingerprint: unknown;
    };
    if (
      !same(receipt.capture, capture) ||
      receipt.requestFingerprint !== row.request_fingerprint ||
      (fingerprint !== undefined && row.request_fingerprint !== fingerprint)
    )
      reject("Admitted capture or fingerprint conflicts");
    return row;
  }
  private validate(
    p: Principal,
    selection: HarnessSelection,
    expected: HarnessAdmissionSelection,
  ) {
    const capture = HarnessAdmissionSelectionSchema.parse(expected);
    const selected = capture.selection;
    if (
      !selected ||
      selection.userId !== userIdFromExternalId(p.userId) ||
      selection.workspaceId !== workspaceIdFromExternalId(p.workspaceId) ||
      selection.environmentId !== p.environmentId ||
      capture.environmentId !== p.environmentId ||
      selection.threadId !== p.threadId ||
      selection.turnId !== p.turnId ||
      selection.runAttemptId !== p.runAttemptId ||
      selection.runId !== p.runId ||
      selection.selectionRevision !== capture.selectionRevision ||
      selection.harness !== selected.harness ||
      selection.instanceId !== selected.instanceId ||
      selection.connectionId !== selected.connectionId ||
      selection.modelId !== selected.modelId
    )
      reject("Resolved runtime binding differs from admitted capture");
  }
}
function envelope(
  p: Principal,
  selection: HarnessSelection,
): StoredHarnessSelection {
  return {
    userId: p.userId,
    workspaceId: p.workspaceId,
    sessionId: p.sessionId,
    threadId: p.threadId,
    turnId: p.turnId,
    runAttemptId: p.runAttemptId,
    runId: p.runId,
    selectionJson: JSON.stringify(HarnessSelectionSchema.parse(selection)),
  };
}
function same(a: unknown, b: unknown) {
  return createStableEventFingerprint(a) === createStableEventFingerprint(b);
}
function json(v: unknown): unknown {
  return typeof v === "string" ? (JSON.parse(v) as unknown) : v;
}
function reject(message: string): never {
  throw new HarnessPersistenceError("binding_conflict", message);
}
