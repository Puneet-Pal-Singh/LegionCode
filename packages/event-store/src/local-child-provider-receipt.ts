import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { ArtifactIdSchema, EventIdSchema, ToolCallIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import { LocalChildResultRootEpochSchema } from "./local-child-result-types.js";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

const PREFIX = "local_child_provider_request_v1:";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_CHILD_PROVIDER_INPUTS = 16;
export const MAX_CHILD_PROVIDER_INPUT_BYTES = 2 * 1024 * 1024;
export const MAX_CHILD_PROVIDER_MANIFEST_BYTES = 16 * 1024 * 1024;

export const ChildProviderScopeSchema = z.object({
  root: LocalTurnArtifactScopeSchema,
  rootEpoch: LocalChildResultRootEpochSchema,
}).strict();
export const ChildProviderRequestIdSchema = z.string().min(1).max(256);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const identity = {
  requestId: ChildProviderRequestIdSchema,
  fingerprint: digestSchema,
};
const inputIds = z.array(ArtifactIdSchema).max(MAX_CHILD_PROVIDER_INPUTS);
const historicalProof = z.object({
  toolCallId: ToolCallIdSchema,
  receiptId: EventIdSchema,
  artifactId: ArtifactIdSchema,
  providerRequestId: ChildProviderRequestIdSchema,
  providerFingerprint: digestSchema,
  providerResponseSha256: digestSchema,
  providerResponseByteLength: z.number().int().min(2).max(MAX_RESPONSE_BYTES),
}).strict();
export const ChildProviderPrepareSchema = z.object({
  ...identity, inputIds,
  // Parallel to fresh artifact IDs. Private report bodies stay in the inbox.
  nestedReportDigests: z.array(digestSchema.nullable()).min(1).max(MAX_CHILD_PROVIDER_INPUTS).optional(),
  history: z.array(historicalProof).min(1).max(MAX_CHILD_PROVIDER_INPUTS).optional(),
}).strict();
export type HistoricalChildProviderProof = z.infer<typeof historicalProof>;
export const ChildProviderLookupSchema = z.object(identity).strict();
export const ChildProviderTokenSchema = ChildProviderLookupSchema.extend({ dispatchToken: z.string().uuid() });
export const ChildProviderSettleSchema = ChildProviderTokenSchema.extend({
  responseJson: z.string().min(2).max(MAX_RESPONSE_BYTES),
});
const evidenceSchema = z.object({
  responseJson: ChildProviderSettleSchema.shape.responseJson,
  sha256: digestSchema,
  byteLength: z.number().int().min(2).max(MAX_RESPONSE_BYTES),
}).strict();

const receipt = ChildProviderPrepareSchema.extend({ scope: ChildProviderScopeSchema });
const live = receipt.extend({ dispatchToken: ChildProviderTokenSchema.shape.dispatchToken });
const receiptSchema = z.discriminatedUnion("state", [
  receipt.extend({ state: z.literal("prepared") }),
  receipt.extend({ state: z.literal("abandoned") }),
  live.extend({ state: z.literal("in_flight") }),
  live.extend({ state: z.literal("ambiguous") }),
  live.extend({ state: z.literal("settled"), evidence: evidenceSchema }),
]);
export type ChildProviderReceipt = z.infer<typeof receiptSchema>;
export type ChildProviderScope = z.infer<typeof ChildProviderScopeSchema>;

export function childProviderReceiptKey(scope: ChildProviderScope, requestId: string): string {
  return PREFIX + sha256(createStableEventFingerprint({ scope, requestId }));
}

export function assertChildProviderManifest(input: z.infer<typeof ChildProviderPrepareSchema>): void {
  const ids = [...input.inputIds, ...(input.history ?? []).map((entry) => entry.artifactId)];
  if (!ids.length || ids.length > MAX_CHILD_PROVIDER_INPUTS || new Set(ids).size !== ids.length ||
      (input.nestedReportDigests && input.nestedReportDigests.length !== input.inputIds.length) ||
      (input.history && new Set(input.history.map((entry) => entry.toolCallId)).size !== input.history.length))
    throw corrupt("Provider request manifest must contain distinct exact child evidence");
}

export function createResponseEvidence(responseJson: string): z.infer<typeof evidenceSchema> {
  const byteLength = Buffer.byteLength(responseJson);
  if (byteLength > MAX_RESPONSE_BYTES || Buffer.from(responseJson).toString("utf8") !== responseJson)
    throw corrupt("Provider response exceeds its byte limit or is invalid UTF-8");
  let response: unknown;
  try {
    response = JSON.parse(responseJson);
  } catch {
    throw corrupt("Provider response is not a normalized JSON object");
  }
  if (response === null || typeof response !== "object" || Array.isArray(response) || JSON.stringify(response) !== responseJson)
    throw corrupt("Provider response is not a normalized JSON object");
  return evidenceSchema.parse({ responseJson, byteLength, sha256: sha256(responseJson) });
}

export function readChildProviderReceipt(db: Database.Database, scope: ChildProviderScope, requestId: string) {
  const parsed = readChildProviderReceiptByKey(db, scope, childProviderReceiptKey(scope, requestId));
  if (parsed && parsed.requestId !== requestId) throw corrupt("Provider request receipt changed identity");
  return parsed;
}

export function readChildProviderReceiptByKey(db: Database.Database, scope: ChildProviderScope, key: string) {
  const row = db.prepare(`SELECT CASE WHEN length(CAST(value AS BLOB))<=? THEN value END AS value
    FROM metadata WHERE key=?`).get(2 * MAX_RESPONSE_BYTES + 65_536, key) as { value: string | null } | undefined;
  if (!row) return null;
  if (row.value === null) throw corrupt("Provider request receipt exceeded its storage bound");
  const parsed = receiptSchema.parse(JSON.parse(row.value));
  assertChildProviderManifest(parsed);
  if (childProviderReceiptKey(scope, parsed.requestId) !== key ||
      createStableEventFingerprint(parsed.scope) !== createStableEventFingerprint(scope))
    throw corrupt("Provider request receipt escaped its exact scope");
  if (parsed.state === "settled") {
    const evidence = createResponseEvidence(parsed.evidence.responseJson);
    if (evidence.sha256 !== parsed.evidence.sha256 || evidence.byteLength !== parsed.evidence.byteLength)
      throw corrupt("Provider response evidence has changed");
  }
  return parsed;
}

function leaseKey(scope: ChildProviderScope): string {
  return PREFIX + "active:" + sha256(createStableEventFingerprint(scope));
}

export function activeChildProviderRequest(db: Database.Database, scope: ChildProviderScope): string | null {
  const row = db.prepare("SELECT value FROM metadata WHERE key=?").get(leaseKey(scope)) as { value: string } | undefined;
  if (!row) return null;
  const requestId = ChildProviderRequestIdSchema.parse(row.value);
  const receipt = readChildProviderReceipt(db, scope, requestId);
  if (!receipt || receipt.state === "settled" || receipt.state === "abandoned")
    throw corrupt("Active request has no unresolved provider receipt");
  return requestId;
}

export function writeChildProviderReceipt(db: Database.Database, receipt: ChildProviderReceipt, create: boolean): void {
  if (!db.inTransaction) throw corrupt("Provider receipt write requires the existing SQLite transaction");
  const key = childProviderReceiptKey(receipt.scope, receipt.requestId);
  if (create) {
    db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(key, JSON.stringify(receipt));
    db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(leaseKey(receipt.scope), receipt.requestId);
    return;
  }
  if (db.prepare("UPDATE metadata SET value=? WHERE key=?").run(JSON.stringify(receipt), key).changes !== 1)
    throw corrupt("Provider receipt disappeared");
  if ((receipt.state === "settled" || receipt.state === "abandoned") &&
      db.prepare("DELETE FROM metadata WHERE key=? AND value=?").run(leaseKey(receipt.scope), receipt.requestId).changes !== 1)
    throw corrupt("Provider request lost its active receipt");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function corrupt(message: string): LocalPersistenceError {
  return new LocalPersistenceError("corrupt", message);
}
