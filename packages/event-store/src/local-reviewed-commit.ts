import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { ArtifactIdSchema, ProtocolTimestampSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint as encode } from "./fingerprint.js";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const reference = z.object({ artifactId: ArtifactIdSchema, commitSha: objectId }).strict();
const grant = z.object({
  repositoryIdentity: z.string().min(1).max(2_048),
  grantedAt: ProtocolTimestampSchema,
});
const effect = z.object({
  commitSha: objectId,
  branchName: z.string().min(1).max(240),
}).strict();
const dispatchSchema = grant.extend({
  scope: LocalTurnArtifactScopeSchema,
  artifactId: ArtifactIdSchema,
  operationId: z.string().uuid(),
  effect: effect.optional(),
}).strict();
const receiptSchema = reference.extend({
  scope: LocalTurnArtifactScopeSchema,
  parentSha: objectId.nullable(),
  ...effect.pick({ branchName: true }).shape,
  ...grant.shape,
  cleanupStatus: z.literal("closed"),
}).strict().refine((receipt) =>
  receipt.parentSha === null || receipt.parentSha.length === receipt.commitSha.length);

type Receipt = z.infer<typeof receiptSchema>;
type Scope = Receipt["scope"];
type Reference = z.infer<typeof reference>;
type Dispatch = z.infer<typeof dispatchSchema>;
type MetadataRow = { key: string; value: string };
type Guard = <T>(operation: () => T) => T;

/** Private evidence from the original saved-commit operation. */
export function createLocalReviewedCommitAccess(database: Database.Database, guard: Guard, scope: Scope) {
  const read = (input: Reference): Receipt | null => {
    const key = storageKey(scope, input);
    const row = database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      const receipt = receiptSchema.parse(JSON.parse(row.value));
      if (storageKey(receipt.scope, receipt) === key) return receipt;
    } catch { /* A malformed record cannot authorize publishing. */ }
    throw new LocalPersistenceError("corrupt", "Stored reviewed commit evidence is invalid");
  };
  function readDispatch(artifactId: Reference["artifactId"]): Dispatch | null {
    const key = dispatchKey(scope, artifactId);
    const row = database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as { value: string } | undefined;
    if (!row) return null;
    const dispatch = dispatchSchema.parse(JSON.parse(row.value));
    if (dispatchKey(dispatch.scope, dispatch.artifactId) !== key)
      throw new LocalPersistenceError("corrupt", "Stored reviewed commit dispatch is invalid");
    return dispatch;
  }
  function previousReceipts(artifactId: Reference["artifactId"]): Receipt[] {
    // Older receipts are keyed by SHA. Only canonical rows for this exact
    // artifact and full original attempt enter the compatibility read.
    const rows = database.prepare(`
      SELECT key, value FROM metadata
      WHERE key GLOB 'local_reviewed_commit_v1:*'
        AND json_extract(CASE WHEN json_valid(value) THEN value END, '$.scope') = ?
        AND json_extract(CASE WHEN json_valid(value) THEN value END, '$.artifactId') = ?
      LIMIT 2
    `).all(encode(scope), artifactId) as MetadataRow[];
    return rows.map(({ key, value }) => {
      const receipt = receiptSchema.parse(JSON.parse(value));
      if (storageKey(receipt.scope, receipt) !== key)
        throw new LocalPersistenceError("corrupt", "Stored reviewed commit evidence is invalid");
      return receipt;
    });
  }
  function requireDispatch(artifactId: Reference["artifactId"], operationId: string): Dispatch {
    const original = readDispatch(artifactId);
    if (!original || original.operationId !== operationId)
      throw new EventStoreError("idempotency_conflict", "Reviewed commit dispatch no longer matches");
    return original;
  }
  return {
    async getReviewedCommit(input: Reference): Promise<Receipt | null> {
      return guard(() => read(reference.parse(input)));
    },
    async readReviewedCommitOutcome(artifactId: Reference["artifactId"]) {
      return guard(() => {
        const id = ArtifactIdSchema.parse(artifactId);
        const dispatch = readDispatch(id);
        if (dispatch) return { status: "dispatch" as const, dispatch };
        const receipts = previousReceipts(id);
        if (receipts.length === 1) return { status: "closed" as const, receipt: receipts[0]! };
        return { status: receipts.length === 0 ? "unrecorded" as const : "ambiguous" as const };
      });
    },
    reserveReviewedCommitDispatch(input: Omit<Dispatch, "scope" | "effect">): boolean {
      const dispatch = dispatchSchema.parse({ ...input, scope });
      return guard(() => database.transaction(() => {
        if (readDispatch(dispatch.artifactId) || previousReceipts(dispatch.artifactId).length) return false;
        database.prepare("INSERT INTO metadata(key, value) VALUES (?, ?)")
          .run(dispatchKey(scope, dispatch.artifactId), encode(dispatch));
        return true;
      }).immediate());
    },
    recordReviewedCommitEffect(input: Reference & { operationId: string; branchName: string }): void {
      const confirmed = effect.parse({ commitSha: input.commitSha, branchName: input.branchName });
      guard(() => database.transaction(() => {
        const dispatch = requireDispatch(input.artifactId, input.operationId);
        if (dispatch.effect && encode(dispatch.effect) !== encode(confirmed))
          throw new EventStoreError("idempotency_conflict", "Reviewed commit effect changed");
        database.prepare("UPDATE metadata SET value = ? WHERE key = ?")
          .run(encode({ ...dispatch, effect: confirmed }), dispatchKey(scope, input.artifactId));
      }).immediate());
    },
    clearReviewedCommitNoEffect(input: Pick<Dispatch, "artifactId" | "operationId">): void {
      guard(() => database.transaction(() => {
        const dispatch = requireDispatch(input.artifactId, input.operationId);
        if (dispatch.effect)
          throw new EventStoreError("idempotency_conflict", "Reviewed commit already has a verified effect");
        database.prepare("DELETE FROM metadata WHERE key = ?").run(dispatchKey(scope, input.artifactId));
      }).immediate());
    },
    async putReviewedCommit(input: Omit<Receipt, "scope">, operationId?: string): Promise<void> {
      const receipt = receiptSchema.parse({ ...input, scope });
      guard(() => database.transaction(() => {
        const dispatch = operationId === undefined
          ? null : requireDispatch(receipt.artifactId, operationId);
        if (dispatch && (dispatch.grantedAt !== receipt.grantedAt ||
            dispatch.repositoryIdentity !== receipt.repositoryIdentity ||
            (dispatch.effect && (dispatch.effect.commitSha !== receipt.commitSha ||
              dispatch.effect.branchName !== receipt.branchName))))
          throw new EventStoreError("idempotency_conflict", "Reviewed commit settlement does not match dispatch");
        const existing = read(receipt);
        if (existing && encode(existing) !== encode(receipt))
          throw new EventStoreError("idempotency_conflict", "Reviewed commit evidence already exists");
        if (!existing)
          database.prepare("INSERT INTO metadata(key, value) VALUES (?, ?)")
            .run(storageKey(scope, receipt), encode(receipt));
        if (dispatch)
          database.prepare("DELETE FROM metadata WHERE key = ?").run(dispatchKey(scope, receipt.artifactId));
      }).immediate());
    },
  };
}

function dispatchKey(scope: Scope, artifactId: Reference["artifactId"]): string {
  const digest = createHash("sha256").update(encode({ scope, artifactId })).digest("hex");
  return `local_reviewed_commit_dispatch_v1:${digest}`;
}

function storageKey(scope: Scope, { artifactId, commitSha }: Reference): string {
  const digest = createHash("sha256").update(encode({ scope, artifactId, commitSha })).digest("hex");
  return `local_reviewed_commit_v1:${digest}`;
}
