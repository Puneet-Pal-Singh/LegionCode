import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { ArtifactIdSchema, ProtocolTimestampSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint as encode } from "./fingerprint.js";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const reference = z.object({ artifactId: ArtifactIdSchema, commitSha: objectId }).strict();
const receiptSchema = reference.extend({
  scope: LocalTurnArtifactScopeSchema,
  parentSha: objectId.nullable(),
  branchName: z.string().min(1).max(240),
  repositoryIdentity: z.string().min(1).max(2_048),
  grantedAt: ProtocolTimestampSchema,
  cleanupStatus: z.literal("closed"),
}).strict().refine((receipt) =>
  receipt.parentSha === null || receipt.parentSha.length === receipt.commitSha.length);

type Receipt = z.infer<typeof receiptSchema>;
type Scope = Receipt["scope"];
type Reference = z.infer<typeof reference>;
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
  return {
    async getReviewedCommit(input: Reference): Promise<Receipt | null> {
      return guard(() => read(reference.parse(input)));
    },
    async putReviewedCommit(input: Omit<Receipt, "scope">): Promise<void> {
      const receipt = receiptSchema.parse({ ...input, scope });
      guard(() => database.transaction(() => {
        const existing = read(receipt);
        if (existing) {
          if (encode(existing) !== encode(receipt))
            throw new EventStoreError("idempotency_conflict", "Reviewed commit evidence already exists");
          return;
        }
        database.prepare("INSERT INTO metadata(key, value) VALUES (?, ?)")
          .run(storageKey(scope, receipt), encode(receipt));
      }).immediate());
    },
  };
}

function storageKey(scope: Scope, { artifactId, commitSha }: Reference): string {
  const digest = createHash("sha256").update(encode({ scope, artifactId, commitSha })).digest("hex");
  return `local_reviewed_commit_v1:${digest}`;
}
