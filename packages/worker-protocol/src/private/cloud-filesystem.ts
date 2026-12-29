export { CloudInspectionResultSchema } from "@repo/platform-protocol";
import { cloudEnvironmentLimits, packageHosts, CloudAccessSchema, CloudSecretWriteSchema, CloudRuntimeInspectionSchema, CloudFilesystemSnapshotSchema } from "@repo/platform-protocol";
import { z } from "zod";

export const CLOUD_FILESYSTEM_PATH = "/api/v1/internal/cloud-filesystem";
export { packageHosts };
export const RuntimeAccessSchema = z.object({
  policy: CloudAccessSchema, values: z.array(CloudSecretWriteSchema).max(16),
}).strict();
export type RuntimeAccess = z.infer<typeof RuntimeAccessSchema>;
const owner = z.string().min(1).max(256).refine(id => id !== "." && id !== "..");
export const CloudFilesystemRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("inspect"), owner, operation: CloudRuntimeInspectionSchema,
    target: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("checkout"), sessionId: z.string().min(1), runId: z.string().min(1),
        leaseId: z.string().min(1), generation: z.number().int().nonnegative().safe(),
        startTree: z.string().regex(/^[a-f0-9]{40}$/), snapshot: CloudFilesystemSnapshotSchema.nullable(),
      }).strict(),
      z.object({
        kind: z.literal("preview"), access: RuntimeAccessSchema.optional(), snapshot: CloudFilesystemSnapshotSchema,
        gitToken: z.string().min(1).max(8192).regex(/^[^\s]+$/).optional(),
      }).strict(),
    ]),
  }).strict(),
  z.object({
    action: z.literal("build"), owner,
    repositories: CloudFilesystemSnapshotSchema.shape.repositories,
    variables: CloudAccessSchema.innerType().shape.variables.optional(),
    installScript: z.string().max(cloudEnvironmentLimits.installScript),
    gitToken: z.string().min(1).max(8192).regex(/^[^\s]+$/),
  }).strict(),
  z.object({
    action: z.enum(["configure", "restore"]), owner,
    access: RuntimeAccessSchema.optional(),
    snapshot: CloudFilesystemSnapshotSchema,
    sessionId: z.string().min(1), leaseId: z.string().min(1), runId: z.string().min(1),
    generation: z.number().int().nonnegative().safe(),
    root: z.string().regex(/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/),
  }).strict(),
]);
export type CloudFilesystemRequest = z.infer<typeof CloudFilesystemRequestSchema>;
export const archivePrefix = (owner: string) => "cloud-environments/" + encodeURIComponent(owner) + "/snapshots/";
