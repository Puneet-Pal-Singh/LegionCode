import { z } from "zod";

// Guard against common accidental disclosures in addition to the user's review.
// Never accept a transcript object, driver identifier, local path or tool payload.
const localPath = /(?:file:\/\/|[a-z]:[\\/](?!\/)|\\\\[^\\\s]+\\|(?:^|[\s("'\x60=:\[])~?\/[\p{L}\p{N}_.-])/iu;
const credential = /(?:\b(?:bearer|basic)\s+[\w+/=-]{8,}|(?:password|passwd|token|secret|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*\S|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|:\/\/[^/\s@]+@)/iu;
const message = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(32_000).refine(text =>
    !!text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(text) &&
    !localPath.test(text) && !credential.test(text)),
}).strict();

// Leave room for transport metadata within the hosted 32 KiB body limit.
export const reviewedHandoffMessagesSchema = z.array(message).min(1).max(64)
  .refine(messages => new TextEncoder().encode(JSON.stringify(messages)).byteLength <= 32_000);

const scope = { owner: z.string().uuid(), workspaceId: z.string().uuid() };
const id = z.string().uuid();
export const ReviewedHandoffRequest = z.discriminatedUnion("action", [
  z.object({ ...scope, action: z.literal("list") }).strict(),
  z.object({ ...scope, action: z.literal("save"), id, messages: reviewedHandoffMessagesSchema }).strict(),
  z.object({ ...scope, action: z.literal("delete"), id }).strict(),
]);

const snapshot = z.object({
  id, workspaceId: scope.workspaceId, createdAt: z.string().datetime(), messages: reviewedHandoffMessagesSchema,
}).strict();
export const ReviewedHandoffResponse = z.object({ items: z.array(snapshot).max(10)
  .refine(items => new Set(items.map(item => item.id)).size === items.length) }).strict();
export type ReviewedHandoffSnapshot = z.infer<typeof snapshot>;
export type ReviewedHandoffResult = z.infer<typeof ReviewedHandoffResponse>;
