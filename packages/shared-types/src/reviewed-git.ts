import { z } from "zod";
import { ApprovalIdSchema, RunIdSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema,
  WorkspaceIdSchema, ToolCallIdSchema, UserIdSchema } from "@repo/platform-protocol";

const field = z.string().min(1).max(4096);
const subject = field.regex(/^[^\r\n\0]+$/).refine(value => value.trim() === value);
const oid = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const blob = z.object({
  mode: z.enum(["100644", "100755", "120000"]),
  oid,
  text: z.string().regex(/^[^\0\uFFFD]*$/),
}).strict().nullable();

export const CommitIntentSchema = z.object({
  message: subject, files: z.array(field).min(1),
}).strict();
export const CommitAuthorSchema = z.object({ name: subject, email: subject }).strict();
export const CommitReviewSchema = z.object({
  operation: z.literal("git_commit"),
  nonce: z.string().uuid(),
  approvalId: ApprovalIdSchema, toolCallId: ToolCallIdSchema,
  workspaceId: WorkspaceIdSchema, checkoutId: field,
  expiresAt: z.number().int().positive(),
  fileCount: z.number().int().positive(),
}).strict();
export type CommitReview = z.infer<typeof CommitReviewSchema>;

// This private envelope never enters a lifecycle event or a tool result.
export const CommitDetailSchema = z.object({
  review: CommitReviewSchema,
  ref: field.startsWith("refs/heads/"), head: z.union([oid, z.literal("unborn")]),
  author: CommitAuthorSchema, message: subject,
  files: z.array(z.object({ path: field, before: blob, after: blob }).strict()
    .refine(file => file.before !== null || file.after !== null)).min(1),
}).strict().refine(detail => detail.files.length === detail.review.fileCount);

export const REVIEW_PAGE_SIZE = 128 * 1024;
export const MAX_REVIEW_BYTES = 5_000_000;
export const CommitPageRequestSchema = z.object({
  turnId: TurnIdSchema, approvalId: ApprovalIdSchema, nonce: z.string().uuid(),
  offset: z.number().int().nonnegative().max(MAX_REVIEW_BYTES),
}).strict();
export type CommitPageRequest = z.infer<typeof CommitPageRequestSchema>;
export const CommitPageSchema = CommitPageRequestSchema.extend({
  text: z.string().min(1).max(REVIEW_PAGE_SIZE),
  length: z.number().int().positive().max(MAX_REVIEW_BYTES),
}).strict();
export type CommitPage = z.infer<typeof CommitPageSchema>;

// Escape invisible characters, bidi controls and line endings in the exact
// representation acknowledged by the client. Never truncate a review.
export function displayCommitReview(value: unknown): string {
  const { files, review, ...header } = CommitDetailSchema.parse(value);
  const quote = (s: string) => JSON.stringify(s).replace(/[^\x20-\x7e]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const lines = [quote(header.ref) + " @ " + header.head, "Author " + quote(header.author.name) +
    " " + quote(header.author.email), "Subject " + quote(header.message),
    "Checkout " + quote(review.checkoutId), "Expires " + new Date(review.expiresAt).toISOString()];
  for (const { path, before, after } of files) {
    lines.push("", "File " + quote(path));
    for (const [label, side] of [["Before", before], ["After", after]] as const) {
      lines.push(label + (side ? " " + side.mode + " " + side.oid : " (absent)"));
      if (side) lines.push(quote(side.text).replace(/\\(?:n|.)/g, s => s === "\\n" ? s + "\n" : s));
    }
  }
  const text = lines.join("\n");
  if (text.length > MAX_REVIEW_BYTES) throw new Error("Review exceeds 5 MB. Select fewer staged changes.");
  return text;
}

export async function acknowledgeCommitReview(review: CommitReview, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(CommitReviewSchema.parse(review)) + "\n" + text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "git_commit:" + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export const ReviewedGitRequestSchema = z.object({
  sessionId: field, leaseId: field, generation: z.number().int().nonnegative(), sandboxId: field,
  checkoutId: field, owner: field, actor: UserIdSchema,
  scope: z.object({ runId: RunIdSchema, threadId: ThreadIdSchema, turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema, workspaceId: WorkspaceIdSchema, root: field }).strict(),
  approvalId: ApprovalIdSchema, toolCallId: ToolCallIdSchema,
  hostedOperationId: z.string().uuid().optional(),
  intent: CommitIntentSchema,
  action: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("prepare"), author: CommitAuthorSchema.nullable() }).strict(),
    z.object({ kind: z.literal("publish"), decidedBy: UserIdSchema, acknowledgment: field }).strict(),
    z.object({ kind: z.literal("cancel"), decidedBy: UserIdSchema, acknowledgment: field }).strict(),
    z.object({ kind: z.literal("receipt"), decidedBy: UserIdSchema, acknowledgment: field }).strict(),
  ]),
}).strict();
export type ReviewedGitRequest = z.infer<typeof ReviewedGitRequestSchema>;
export const ReviewedGitReceiptSchema = z.object({ commitSha: oid, branchName: field }).strict();
export const ReviewedGitRefusalSchema = z.object({
  kind: z.enum(["not_dispatched", "parent_changed"]),
  acknowledgment: z.string().regex(/^git_commit:[a-f0-9]{64}$/),
}).strict();

export const ReviewedGitLookupResultSchema = z.union([ReviewedGitReceiptSchema, ReviewedGitRefusalSchema]);

// Lookup carries no intent or approval and cannot be converted into a publication.
export const HostedReceiptLookupSchema = ReviewedGitRequestSchema.omit({ intent: true, action: true }).extend({
  hostedOperationId: z.string().uuid(),
  action: z.object({ kind: z.literal("lookup") }).strict(),
}).strict();
export type HostedReceiptLookup = z.infer<typeof HostedReceiptLookupSchema>;

const operationId = z.string().uuid();
const confirmation = z.object({
  kind: z.literal("confirm"), intent: CommitIntentSchema, operationId,
  acknowledgment: z.string().regex(/^git_commit:[a-f0-9]{64}$/),
}).strict();
export const HostedCommitPayloadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("prepare"), intent: CommitIntentSchema,
    author: CommitAuthorSchema.extend({ email: z.string().email().max(4096) }).optional(),
  }).strict(),
  confirmation,
  confirmation.extend({ kind: z.literal("cancel") }),
  z.object({ kind: z.literal("lookup"), operationId }).strict(),
]);
export type HostedCommitPayload = z.infer<typeof HostedCommitPayloadSchema>;
export const HostedCommitResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prepared"), operationId, detail: CommitDetailSchema }).strict(),
  z.object({ kind: z.literal("committed"), operationId, receipt: ReviewedGitReceiptSchema }).strict(),
  z.object({ kind: z.literal("conflict"), operationId }).strict(),
  z.object({ kind: z.literal("unknown"), operationId }).strict(),
]);
export type HostedCommitResult = z.infer<typeof HostedCommitResultSchema>;

export interface ReviewedGitPort {
  readPage(request: CommitPageRequest): CommitPage;
  matches(review: CommitReview, acknowledgment: string): boolean;
  discard(approvalId: string): void;
  prepare(toolCallId: string, approvalId: string, intent: unknown): Promise<CommitReview>;
  publish(review: CommitReview, intent: unknown, decidedBy: string, acknowledgment: string,
    signal?: AbortSignal): Promise<z.infer<typeof ReviewedGitReceiptSchema> | z.infer<typeof ReviewedGitRefusalSchema>>;
}
