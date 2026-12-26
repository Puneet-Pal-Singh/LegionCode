import { z } from "zod";
export const STORAGE_CHANNEL = "desktop:storage";
export const StorageArea = z.enum([
  "artifacts", "visualizations", "attachments", "worktrees", "exports", "sessions",
  "archived_sessions", "turn-diff-snapshots", "logs", "tmp", "cache", "skills", "commands",
]);
const id = z.string().min(1).max(1024);
export const StorageCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect") }).strict(),
  z.object({ action: z.literal("reveal"), area: StorageArea.optional() }).strict(),
  z.object({ action: z.literal("choose") }).strict(),
  z.object({ action: z.literal("reset") }).strict(),
  z.object({ action: z.literal("clear") }).strict(),
  z.object({
    action: z.literal("save"), thread: id, message: id, name: id,
    kind: z.enum(["artifact", "visualization", "attachment", "export", "snapshot", "session", "archived"]),
    content: z.string().min(1).max(16_000_000), reveal: z.boolean().optional(),
  }).strict(),
]);
export const StorageResult = z.object({
  path: z.string(),
  rows: z.array(z.object({
    area: StorageArea, path: z.string(), bytes: z.number(), files: z.number(), partial: z.boolean(),
  })).optional(),
  custom: z.boolean().optional(),
  historyBytes: z.number().optional(),
  removed: z.number().optional(),
});
export type StorageRequest = z.infer<typeof StorageCommand>;
export type StorageResponse = z.infer<typeof StorageResult>;
