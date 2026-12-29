import { cloudEnvironmentLimits, CloudHostSchema, CloudPortSchema } from "./cloud-access.js";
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
export const CloudInspectionSchema = z.union([CloudRuntimeInspectionSchema, z.object({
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
    revisions: z.array(z.string().regex(/^[a-f0-9]{40}$/)).max(cloudEnvironmentLimits.repositories).optional(),
    setupEnvironmentId: z.string().uuid().optional(),
    name: z.string().max(cloudEnvironmentLimits.name).optional(),
    repositories: z.array(z.string().max(256)).max(cloudEnvironmentLimits.repositories),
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
export type CloudInspectionResult = z.infer<typeof CloudInspectionResultSchema>;

export async function cloudReviewDigest(changes: z.infer<typeof changesResult>) {
  const content = JSON.stringify([changes.branch, changes.base, changes.patch]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
