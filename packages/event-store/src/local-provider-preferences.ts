import type Database from "better-sqlite3";
import { WorkspaceIdSchema, type WorkspaceId } from "@repo/platform-protocol";
import { z } from "zod";

const RecordSchema = z
  .object({
    version: z.literal(1),
    workspaceId: WorkspaceIdSchema,
    preferences: z.record(z.unknown()),
  })
  .strict();
const key = (workspaceId: WorkspaceId) =>
  `provider_preferences_v1:${WorkspaceIdSchema.parse(workspaceId)}`;
const PROFILE_VISIBILITY_KEY = "provider_profile_visibility_v1";
const ProfileVisibilityRecordSchema = z.object({
  version: z.literal(1),
  visibleModelIds: z.record(z.array(z.string())),
}).strict();

/** Secret-free records within the existing process-owned SQLite metadata table. */
export class LocalProviderPreferencesRecords {
  constructor(private readonly database: Database.Database) {}
  read(workspaceId: WorkspaceId): unknown | null {
    const stored = this.readRecord(key(workspaceId));
    if (stored === undefined) return null;
    const record = RecordSchema.parse(stored);
    if (record.workspaceId !== workspaceId)
      throw new Error("Provider preferences scope is invalid");
    return record.preferences;
  }
  write(workspaceId: WorkspaceId, preferences: unknown): void {
    this.writeRecord(key(workspaceId), RecordSchema.parse({ version: 1, workspaceId, preferences }));
  }
  readProfileVisibility(): Record<string, string[]> {
    const stored = this.readRecord(PROFILE_VISIBILITY_KEY);
    return stored === undefined ? {} : ProfileVisibilityRecordSchema.parse(stored).visibleModelIds;
  }
  writeProfileVisibility(visibleModelIds: Record<string, string[]>): void {
    this.writeRecord(PROFILE_VISIBILITY_KEY, ProfileVisibilityRecordSchema.parse({ version: 1, visibleModelIds }));
  }
  private readRecord(recordKey: string): unknown {
    const row = this.database
      .prepare("SELECT value FROM metadata WHERE key = ?")
      .get(recordKey) as { value: string } | undefined;
    if (!row) return undefined;
    if (Buffer.byteLength(row.value) > 256 * 1024)
      throw new Error("Stored provider preferences exceed their bound");
    return JSON.parse(row.value) as unknown;
  }
  private writeRecord(recordKey: string, record: object): void {
    const value = JSON.stringify(record);
    if (Buffer.byteLength(value) > 256 * 1024)
      throw new Error("Provider preferences exceed their bound");
    this.database
      .transaction(() => {
        this.database
          .prepare(
            "INSERT INTO metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          )
          .run(recordKey, value);
      })
      .immediate();
  }
}
