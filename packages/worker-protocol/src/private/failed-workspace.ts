import { z } from "zod";

export const FAILED_WORKSPACE_BYTES = 5_000_000;
const objectId = z.string().regex(/^(?!0{40}$)[0-9a-f]{40}$/);
const edition = z.object({
  treeSha: objectId,
  patch: z.string().max(FAILED_WORKSPACE_BYTES),
}).strict();

export const FailedWorkspaceBaseSchema = z.object({
  baseCommitSha: objectId,
  baseTreeSha: objectId,
}).strict();

export const FailedWorkspaceCaptureSchema = FailedWorkspaceBaseSchema.extend({
  observedHeadSha: objectId,
  editions: z.object({ head: edition, index: edition, worktree: edition }).strict(),
}).superRefine((capture, ctx) => {
  if (new TextEncoder().encode(JSON.stringify(capture)).length > FAILED_WORKSPACE_BYTES ||
      Object.values(capture.editions).some(value =>
        (value.treeSha === capture.baseTreeSha) !== (value.patch === "") ||
        (value.patch && (!value.patch.startsWith("diff --git ") || !value.patch.endsWith("\n") || value.patch.includes("\0")))) ||
      (capture.observedHeadSha === capture.baseCommitSha && capture.editions.head.treeSha !== capture.baseTreeSha))
    ctx.addIssue({ code: "custom", message: "Invalid failed workspace capture" });
});

export type FailedWorkspaceCapture = z.infer<typeof FailedWorkspaceCaptureSchema>;
