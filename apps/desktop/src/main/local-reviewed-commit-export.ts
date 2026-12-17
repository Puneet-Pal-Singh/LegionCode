import { ArtifactIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const maxPackBytes = 8 * 1024 * 1024;

export const ReviewedCommitExportRequestSchema = z.object({
  type: z.literal("export-reviewed-commit"),
  turnId: TurnIdSchema,
  artifactId: ArtifactIdSchema,
  commitSha: objectId,
}).strict();

export const ReviewedCommitExportReplySchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    commitSha: objectId,
    parentSha: objectId,
    pack: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength >= 32 && bytes.byteLength <= maxPackBytes),
  }).strict(),
  z.object({ ok: z.literal(false) }).strict(),
]);

export type ReviewedCommitExportRequest = Omit<z.infer<typeof ReviewedCommitExportRequestSchema>, "type">;
export type ReviewedCommitExportReply = z.infer<typeof ReviewedCommitExportReplySchema>;
