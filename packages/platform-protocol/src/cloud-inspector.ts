import { CloudHostSchema, CloudPortSchema } from "./cloud-access.js";
import { RunAttemptIdSchema, RunIdSchema, TaskCheckoutIdSchema, ThreadIdSchema, TurnIdSchema } from "./ids.js";
import { ContentDigestSchema, GitObjectIdSchema } from "./task-workspaces.js";
import { z } from "zod";

const coordinate = (max: number) => z.number().int().min(0).max(max);
const pointer = z.object({
  x: coordinate(1023), y: coordinate(767),
  button: z.enum(["left", "right", "up", "down"]),
}).strict();
const key = z.object({
  key: z.string().regex(/^(?:[ -~]|Return|Escape|BackSpace|Tab|Delete|Left|Right|Up|Down|Home|End|Page_Up|Page_Down)$/),
  ctrl: z.boolean(),
}).strict();
export const CloudRuntimeInspectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("http"), port: CloudPortSchema }).strict(),
  z.object({ kind: z.literal("ssh"), profile: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/) }).strict(),
  z.object({ kind: z.literal("describe"), details: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal("changes"), index: coordinate(7), base: z.enum(["start", "head"]) }).strict(),
  z.object({
    kind: z.literal("desktop"),
    viewer: z.string().uuid(),
    action: z.enum(["open", "watch", "take", "release", "input"]),
    events: z.array(z.union([pointer, key, z.object({ app: z.enum(["browser", "terminal", "files"]) }).strict()])).max(32),
  }).strict(),
]);
const reviewText = z.object({
  title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(6000),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const RECOVERY_PAGE_BYTES = 256 * 1024;
const recoveryBytes = coordinate(5_000_000);
const recoverySelection = {
  kind: z.literal("recovery"),
  turnId: TurnIdSchema,
  threadId: ThreadIdSchema,
  runAttemptId: RunAttemptIdSchema,
  edition: z.enum(["head", "index", "worktree"]),
  offset: recoveryBytes.multipleOf(RECOVERY_PAGE_BYTES),
};
export const CloudRecoveryInspectionSchema = z.object({
  ...recoverySelection,
  sha256: ContentDigestSchema.optional(),
}).strict().refine(page => page.offset === 0 || page.sha256 !== undefined,
  "Continuation requires the original edition digest");

export const CloudRecoveryPageSchema = z.object({
  ...recoverySelection,
  sessionId: z.string().min(1).max(256),
  runId: RunIdSchema,
  workspaceId: z.string().min(1).max(256),
  checkoutId: TaskCheckoutIdSchema,
  baseCommitSha: GitObjectIdSchema,
  observedHeadSha: GitObjectIdSchema,
  capturedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  treeSha: GitObjectIdSchema,
  sha256: ContentDigestSchema,
  totalBytes: recoveryBytes,
  byteLength: coordinate(RECOVERY_PAGE_BYTES),
  dataBase64: z.string().max(4 * Math.ceil(RECOVERY_PAGE_BYTES / 3)),
  nextOffset: recoveryBytes.nullable(),
}).strict().refine(page => {
  const end = page.offset + page.byteLength;
  if (!(Date.parse(page.capturedAt) < Date.parse(page.expiresAt)) ||
      (page.totalBytes > 0 && page.offset >= page.totalBytes) ||
      page.byteLength !== Math.min(RECOVERY_PAGE_BYTES, page.totalBytes - page.offset) ||
      page.nextOffset !== (end < page.totalBytes ? end : null) ||
      page.dataBase64.length !== 4 * Math.ceil(page.byteLength / 3)) return false;
  try {
    const bytes = atob(page.dataBase64);
    return bytes.length === page.byteLength && btoa(bytes) === page.dataBase64;
  } catch {
    return false;
  }
}, "Invalid recovery page");
export type CloudRecoveryPage = z.infer<typeof CloudRecoveryPageSchema>;

export const CloudInspectionSchema = z.union([CloudRuntimeInspectionSchema, CloudRecoveryInspectionSchema, z.object({
  kind: z.literal("review"), index: coordinate(7), create: reviewText.optional(),
}).strict()]);
const count = z.number().int().nonnegative();
const changesResult = z.object({
  kind: z.literal("changes"), branch: z.string().max(256), base: z.string().regex(/^[0-9a-f]{40}$/),
  additions: count, deletions: count, patch: z.string().max(200000), truncated: z.boolean(),
}).strict();
export const CloudInspectionResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("http"), status: z.number().int().min(100).max(599), body: z.string().max(131072) }).strict(),
  z.object({ kind: z.literal("ssh"), host: CloudHostSchema, port: z.number().int().min(1).max(65535),
    user: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/) }).strict(),
  z.object({
    kind: z.literal("describe"),
    changesOnly: z.boolean().optional(),
    ports: z.array(CloudPortSchema).max(16).optional(),
    ssh: z.boolean().optional(),
    environmentId: z.string().uuid().optional(),
    snapshotId: z.string().uuid().optional(),
    revisions: z.array(z.string().regex(/^[a-f0-9]{40}$/)).max(8).optional(),
    setupEnvironmentId: z.string().uuid().optional(),
    name: z.string().max(80).optional(),
    repositories: z.array(z.string().max(256)).max(8),
  }).strict(),
  changesResult,
  z.object({
    kind: z.literal("review"),
    draft: reviewText.extend({ changes: changesResult, createdAt: count }).nullable(),
  }).strict(),
  z.object({
    kind: z.literal("desktop"), frame: z.string().min(4).max(800000).regex(/^[A-Za-z0-9+/]+=*$/),
    control: z.enum(["view", "mine", "busy"]),
  }).strict(),
]);
export type CloudInspection = z.infer<typeof CloudInspectionSchema>;
export const HostedInspectionResultSchema = z.union([CloudInspectionResultSchema, CloudRecoveryPageSchema]);
export type CloudInspectionResult = z.infer<typeof HostedInspectionResultSchema>;

export async function cloudReviewDigest(changes: z.infer<typeof changesResult>) {
  const content = JSON.stringify([changes.branch, changes.base, changes.patch]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
