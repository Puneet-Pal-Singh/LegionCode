import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { ArtifactIdSchema, EventIdSchema, type EventId } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import {
  LocalChildResultArtifactSchema,
  LocalChildResultBindingSchema,
  type LocalChildResultArtifact,
  type LocalChildResultBinding,
} from "./local-child-result-types.js";

export const LOCAL_CHILD_RESULT_ARTIFACT_PREFIX = "turn_artifact_v1:child-result:";
const RecordSchema = z.object({
  binding: LocalChildResultBindingSchema,
  artifact: LocalChildResultArtifactSchema,
  output: z.string().max(1_048_576),
}).strict();

export function putChildResultArtifactWithin(
  database: Database.Database,
  binding: LocalChildResultBinding,
  terminalEventId: EventId,
  output: string,
): LocalChildResultArtifact {
  EventIdSchema.parse(terminalEventId);
  const bytes = Buffer.from(output, "utf8");
  if (bytes.length > 1_048_576 || bytes.toString("utf8") !== output)
    throw new LocalPersistenceError("unavailable", "Child result exceeds its supported UTF-8 bounds");
  const sha256 = digest(bytes);
  const key = storageKey(binding, terminalEventId, sha256);
  const artifact = LocalChildResultArtifactSchema.parse({
    artifactId: ArtifactIdSchema.parse(`art_${key.slice(LOCAL_CHILD_RESULT_ARTIFACT_PREFIX.length)}`),
    terminalEventId, sha256, byteLength: bytes.length,
  });
  const encoded = createStableEventFingerprint({ binding, artifact, output });
  const prior = database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value: string } | undefined;
  if (prior && prior.value !== encoded)
    throw new EventStoreError("idempotency_conflict", "Child terminal already has different result bytes");
  if (!prior) database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(key, encoded);
  return artifact;
}

export function readChildResultArtifact(
  database: Database.Database,
  binding: LocalChildResultBinding,
  artifact: LocalChildResultArtifact,
): string {
  const key = storageKey(binding, artifact.terminalEventId, artifact.sha256);
  const row = database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value: string } | undefined;
  if (!row) throw corrupt();
  const record = validateChildResultArtifact(key, row.value);
  if (createStableEventFingerprint({ binding, artifact }) !==
      createStableEventFingerprint({ binding: record.binding, artifact: record.artifact })) throw corrupt();
  return record.output;
}

export function validateChildResultArtifact(key: string, value: string) {
  const record = RecordSchema.parse(JSON.parse(value));
  const bytes = Buffer.from(record.output, "utf8");
  if (key !== storageKey(record.binding, record.artifact.terminalEventId, record.artifact.sha256) ||
      record.artifact.artifactId !== `art_${key.slice(LOCAL_CHILD_RESULT_ARTIFACT_PREFIX.length)}` ||
      record.artifact.byteLength !== bytes.length || record.artifact.sha256 !== digest(bytes) ||
      bytes.toString("utf8") !== record.output) throw corrupt();
  return record;
}

function storageKey(binding: LocalChildResultBinding, terminalEventId: EventId, sha256: string): string {
  return LOCAL_CHILD_RESULT_ARTIFACT_PREFIX + digest(createStableEventFingerprint({ binding, terminalEventId, sha256 }));
}
function digest(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
function corrupt() {
  return new LocalPersistenceError("corrupt", "Child result bytes do not match their durable receipt");
}
