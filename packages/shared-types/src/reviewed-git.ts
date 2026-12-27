import { z } from "zod";
import { ApprovalIdSchema, RunIdSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema,
  WorkspaceIdSchema, ToolCallIdSchema, UserIdSchema } from "@repo/platform-protocol";

const field = z.string().min(1).max(1024);
const subject = field.regex(/^[^\r\n\0]+$/).refine(value => value.trim() === value);
const oid = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const blob = z.object({
  mode: z.enum(["100644", "100755", "120000"]),
  oid,
  text: z.string().max(16384).regex(/^[^\0\uFFFD]*$/),
}).strict().nullable();

export const CommitIntentSchema = z.object({
  message: subject, files: z.array(field).min(1).max(20),
}).strict();
export const CommitAuthorSchema = z.object({ name: subject, email: subject }).strict();
export const CommitReviewSchema = z.object({
  operation: z.literal("git_commit"),
  nonce: z.string().uuid(),
  approvalId: ApprovalIdSchema, toolCallId: ToolCallIdSchema,
  workspaceId: WorkspaceIdSchema, checkoutId: field,
  ref: field.startsWith("refs/heads/"), head: z.union([oid, z.literal("unborn")]),
  author: CommitAuthorSchema, message: subject,
  expiresAt: z.number().int().positive(),
  files: z.array(z.object({ path: field, before: blob, after: blob }).strict()
    .refine(file => file.before !== null || file.after !== null)).min(1).max(20),
}).strict();
export type CommitReview = z.infer<typeof CommitReviewSchema>;

// Escape invisible characters, bidi controls and line endings in the exact
// representation acknowledged by the client. Never truncate a review.
export function displayCommitReview(value: unknown): string {
  const review = CommitReviewSchema.parse(value);
  const text = JSON.stringify({ ...review, expires: new Date(review.expiresAt).toISOString() }, null, 2)
    .replace(/[^\x20-\x7e\n]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  if (text.length > 24576) throw new Error("Select a smaller staged change for review.");
  return text;
}

export async function acknowledgeCommitReview(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(displayCommitReview(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "git_commit:" + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export const ReviewedGitRequestSchema = z.object({
  sessionId: field, leaseId: field, generation: z.number().int().nonnegative(), sandboxId: field,
  checkoutId: field, owner: field, actor: UserIdSchema,
  scope: z.object({ runId: RunIdSchema, threadId: ThreadIdSchema, turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema, workspaceId: WorkspaceIdSchema, root: field }).strict(),
  approvalId: ApprovalIdSchema, toolCallId: ToolCallIdSchema,
  intent: CommitIntentSchema,
  action: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("prepare"), author: CommitAuthorSchema.nullable() }).strict(),
    z.object({ kind: z.literal("publish"), decidedBy: UserIdSchema, acknowledgment: field }).strict(),
    z.object({ kind: z.literal("receipt"), decidedBy: UserIdSchema, acknowledgment: field }).strict(),
  ]),
}).strict();
export type ReviewedGitRequest = z.infer<typeof ReviewedGitRequestSchema>;
export const ReviewedGitReceiptSchema = z.object({ commitSha: oid, branchName: field }).strict();

export interface ReviewedGitPort {
  prepare(toolCallId: string, approvalId: string, intent: unknown): Promise<CommitReview>;
  publish(review: CommitReview, intent: unknown, decidedBy: string, acknowledgment: string,
    signal?: AbortSignal): Promise<z.infer<typeof ReviewedGitReceiptSchema>>;
}
