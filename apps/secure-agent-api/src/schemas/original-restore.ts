import { z } from "zod";

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-zA-Z0-9][a-zA-Z0-9_-]{5,127}$`));
const objectId = z.string().regex(/^(?!0{40}$)[a-f0-9]{40}$/);

// The authenticated issuer verifies the artifact. Secure accepts only the
// SHA-1 checkout subset of ResumeWorkspaceSnapshotRef.
export const PlanRestoreSchema = z.object({
  snapshot: z.object({
    schemaVersion: z.literal(1),
    artifactId: id("art"),
    payloadObjectKey: z.string().min(1).max(1024),
    userId: id("usr"),
    workspaceId: id("wrk"),
    threadId: id("thr"),
    sourceRunId: id("run"),
    sourceTurnId: id("trn"),
    sourceRunAttemptId: id("attempt"),
    baseSnapshotId: id("wsnap"),
    baseCommitSha: objectId,
    terminalTreeSha: objectId,
    patchSha256: z.string().regex(/^[a-f0-9]{64}$/),
    byteLength: z.number().int().nonnegative().max(5_000_000),
  }).strict(),
  baseTreeSha: objectId,
  checkoutId: id("checkout"),
  runAttemptId: id("attempt"),
}).strict().refine(({ snapshot: ref, baseTreeSha, runAttemptId }) =>
  (ref.byteLength === 0) === (ref.terminalTreeSha === baseTreeSha) && ref.sourceRunAttemptId !== runAttemptId &&
  ref.payloadObjectKey === [
    "resume-workspace-snapshots", ref.userId, ref.workspaceId, ref.threadId,
    ref.sourceRunId, ref.sourceTurnId, ref.sourceRunAttemptId, ref.artifactId, "workspace.patch",
  ].join("/"), "Invalid restoration provenance");

// The v2 command path still requires a nonempty patch.
export const OriginalRestoreSchema = PlanRestoreSchema.refine(value => value.snapshot.byteLength > 0);
export type OriginalRestore = z.infer<typeof OriginalRestoreSchema>;

export const RestorePatchSchema = z.string().min(1).max(5_000_000).refine(value =>
  value.startsWith("diff --git ") && !/[\uD800-\uDFFF]/u.test(value) &&
  new TextEncoder().encode(value).byteLength <= 5_000_000);

export const RestoreIndexId = z.string().regex(/^[A-Za-z0-9]{24}$/);

export const RestoreCommandSchema = z.discriminatedUnion("phase", [
  z.object({ action: z.literal("restore"), phase: z.literal("reserve") }).strict(),
  z.object({
    action: z.literal("restore"),
    phase: z.enum(["preview", "apply"]),
    index: RestoreIndexId,
    patch: RestorePatchSchema,
  }).strict(),
]);
export type RestoreCommand = z.infer<typeof RestoreCommandSchema>;

export function restoreIndex(index: string) {
  return ".git/index.legioncode-restore-" + RestoreIndexId.parse(index);
}
