import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { EventIdSchema, ItemIdSchema, ToolCallIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { createStableEventFingerprint } from "./fingerprint.js";
import { LocalPersistenceError } from "./errors.js";
import { ChildProviderScopeSchema, type ChildProviderScope } from "./local-child-provider-receipt.js";
import { LocalChildResultArtifactSchema } from "./local-child-result-types.js";

export const LOCAL_CHILD_WAIT_TOOL = "subagent_wait";

const PREFIX = "local_child_wait_v1:";
const pin = z.object({
  scope: ChildProviderScopeSchema,
  toolCallId: ToolCallIdSchema,
  itemId: ItemIdSchema,
  startedEventId: EventIdSchema,
  result: z.object({
    artifact: LocalChildResultArtifactSchema,
    status: z.enum(["completed", "failed", "interrupted"]),
  }).strict().nullable(),
}).strict();
const schema = z.discriminatedUnion("state", [
  pin.extend({ state: z.literal("pinned") }),
  pin.extend({ state: z.literal("completed"), completedEventId: EventIdSchema }),
  pin.extend({
    state: z.literal("released"),
    releasedEventId: EventIdSchema,
    releasedEventType: z.enum(["tool_call.failed", "tool_call.declined", "tool_call.interrupted"]),
  }),
]);

export type LocalChildWaitReceipt = z.infer<typeof schema>;
type ToolCallId = LocalChildWaitReceipt["toolCallId"];

export function childWaitScopeKey(scope: ChildProviderScope) {
  return createHash("sha256").update(createStableEventFingerprint(scope)).digest("hex");
}

function waitKey(scope: ChildProviderScope, toolCallId: ToolCallId) {
  return PREFIX + childWaitScopeKey(scope) + ":" + toolCallId;
}

function artifactKey(artifactId: string) {
  return PREFIX + "result:" + artifactId;
}

export function readChildWaitReceipt(db: Database.Database, scope: ChildProviderScope, toolCallId: ToolCallId) {
  const row = db.prepare("SELECT value FROM metadata WHERE key=?").get(waitKey(scope, toolCallId)) as { value: string } | undefined;
  if (!row) return null;
  const receipt = schema.parse(JSON.parse(row.value));
  if (receipt.toolCallId !== toolCallId || childWaitScopeKey(receipt.scope) !== childWaitScopeKey(scope))
    throw corrupt("Child wait receipt escaped its canonical scope");
  if (receipt.result) {
    const ownsResult = findChildWaitCall(db, receipt.result.artifact.artifactId) === toolCallId;
    if (ownsResult === (receipt.state === "released")) throw corrupt("Child wait receipt disagrees with its result ownership");
  }
  return receipt;
}

export function releaseChildWaitReceipt(db: Database.Database, receipt: Extract<LocalChildWaitReceipt, { state: "released" }>) {
  if (!db.inTransaction) throw corrupt("Child wait release requires the canonical SQLite writer");
  if (receipt.result && db.prepare("DELETE FROM metadata WHERE key=? AND value=?")
      .run(artifactKey(receipt.result.artifact.artifactId), receipt.toolCallId).changes !== 1)
    throw corrupt("Child wait pin lost ownership before release");
  if (db.prepare("UPDATE metadata SET value=? WHERE key=? AND json_extract(value,'$.state')='pinned'")
      .run(JSON.stringify(schema.parse(receipt)), waitKey(receipt.scope, receipt.toolCallId)).changes !== 1)
    throw corrupt("Child wait receipt changed before release");
}

export function findChildWaitCall(db: Database.Database, artifactId: string) {
  const row = db.prepare("SELECT value FROM metadata WHERE key=?").get(artifactKey(artifactId)) as { value: string } | undefined;
  return row ? ToolCallIdSchema.parse(row.value) : null;
}

export function insertChildWaitPin(db: Database.Database, receipt: Extract<LocalChildWaitReceipt, { state: "pinned" }>) {
  if (!db.inTransaction) throw corrupt("Child wait pin requires the canonical SQLite writer");
  db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
    .run(waitKey(receipt.scope, receipt.toolCallId), JSON.stringify(schema.parse(receipt)));
  if (receipt.result) {
    db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run(artifactKey(receipt.result.artifact.artifactId), receipt.toolCallId);
  }
}

export function completeChildWaitReceipt(db: Database.Database, receipt: Extract<LocalChildWaitReceipt, { state: "completed" }>) {
  if (!db.inTransaction) throw corrupt("Child wait completion requires the canonical SQLite writer");
  if (db.prepare("UPDATE metadata SET value=? WHERE key=?")
      .run(JSON.stringify(schema.parse(receipt)), waitKey(receipt.scope, receipt.toolCallId)).changes !== 1)
    throw corrupt("Child wait pin disappeared before completion");
}

function corrupt(message: string) {
  return new LocalPersistenceError("corrupt", message);
}
