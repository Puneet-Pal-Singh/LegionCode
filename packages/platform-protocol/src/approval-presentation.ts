import { z } from "zod";

/** Exact display facts from an already validated tool call, never an authorization input.
 * Tool schemas retain their existing size/byte/path limits; consent is not truncated.
 */
const ExecutablePresentationSchema = z.object({
  kind: z.literal("executable"),
  title: z.string().min(1),
  executable: z.string().min(1),
  args: z.array(z.string()),
  cwd: z.string().min(1),
}).strict();

export const ApprovalExecutionPresentationSchema = z.discriminatedUnion("kind", [
  ExecutablePresentationSchema,
  z.object({
    kind: z.literal("shell"),
    title: z.string().min(1),
    command: z.string().min(1),
    cwd: z.string().min(1),
  }).strict(),
  z.object({
    kind: z.literal("files"),
    title: z.string().min(1),
    paths: z.array(z.string().min(1)).min(1).max(20),
  }).strict(),
]);

export type ApprovalExecutionPresentation = z.infer<typeof ApprovalExecutionPresentationSchema>;
