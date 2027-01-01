import { z } from "zod";
import { DelegationIdSchema, RunAttemptIdSchema, RunIdSchema, ThreadIdSchema, ToolCallIdSchema, TurnIdSchema } from "./ids.js";

/** Provider evidence attached to the admitted parent attempt. */
export const ObservedDelegationSchema = z
  .object({
    delegationId: DelegationIdSchema,
    parentDelegationId: DelegationIdSchema.optional(),
    provider: z.enum(["native", "codex", "opencode", "claude"]),
    providerChildId: z.string().min(1).max(256),
    // Evidence of a separate admission. This receipt grants no control authority.
    reviewChild: z.object({
      // New admissions should supply the journal ID. Four-ID receipts remain read-only.
      taskId: z.string().regex(/^[a-f0-9]{64}$/u).brand<"ReviewTaskId">().optional(),
      threadId: ThreadIdSchema,
      turnId: TurnIdSchema,
      runId: RunIdSchema,
      runAttemptId: RunAttemptIdSchema,
    }).strict().optional(),
    // A turn belongs to the same worker. Only a start can advance its lifecycle.
    childTurnId: z.string().min(1).max(256).regex(/^\S+$/u).optional(),
    childTurnStarted: z.boolean().optional(),
    reportedAgentNickname: z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
    reportedAgentRole: z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
    title: z.string().trim().min(1).max(256),
    status: z.enum([
      "working",
      "completed",
      "failed",
      "interrupted",
      "unknown",
    ]),
    // Public activity only. Never persist tool arguments, source or provider history here.
    cloudTask: z.string().trim().min(1).max(512).optional(),
    // A progress receipt carries the destination only. Message bodies stay
    // in the attempt's bounded queues and never enter delegation history.
    messageTarget: z.union([z.literal("parent"), DelegationIdSchema]).optional(),
    inboxReceipt: z.object({
      messageId: z.union([z.string().uuid(), ToolCallIdSchema]),
      state: z.enum(["queued", "applied", "cancelled", "uncertain"]),
    }).strict().optional(),
    messagesApplied: z.number().int().min(1).max(4).optional(),
    undeliveredMessages: z.number().int().min(1).max(4).optional(),
    cloudPreview: z.string().min(1).max(4096).optional(),
    // Links a parent-authorized action to its requester without duplicating
    // the command, source text, output or permission decision.
    workerAction: z.object({
      checkout: z.literal("private").optional(),
      id: z.string().min(1).max(160),
      tool: z.enum(["request_edit", "request_verification", "request_shell"]),
      state: z.enum(["running", "completed", "failed", "interrupted"]),
    }).strict().optional(),
    inspection: z.object({
      id: z.string().min(1).max(160),
      tool: z.enum(["read_file", "list_files", "glob", "grep"]),
      state: z.enum(["running", "completed", "failed", "denied", "interrupted"]),
    }).strict().optional(),
    // Display-only evidence. Never inject a provider child's text as a root message.
    reportedReply: z.object({
      id: z.string().min(1).max(256),
      text: z.string().min(1).max(16_384),
      truncated: z.boolean(),
    }).strict().optional(),
    reportedModel: z.string().min(1).max(192).nullable(),
    reportedAgentPath: z.string().max(256).regex(/^\/root(?:\/[a-z0-9_]+)+$/u).optional(),
    reportedReasoningEffort: z.string().max(48).regex(/^[a-z0-9_-]+$/u).optional(),
  })
  .strict()
  .refine(({ provider, childTurnId, childTurnStarted, cloudTask, cloudPreview, status, reportedReply, inspection, messagesApplied,
    providerChildId, delegationId, parentDelegationId, workerAction, undeliveredMessages, messageTarget, inboxReceipt,
    reviewChild, reportedAgentRole }) =>
    (!reviewChild || (provider !== "native" && reportedAgentRole === "reviewer" &&
      !parentDelegationId && !cloudTask && !inspection && !reportedReply && childTurnId &&
      status !== "unknown" &&
      /^[a-f0-9]{64}$/u.test(providerChildId) && /^[a-f0-9]{64}$/u.test(childTurnId))) &&
    (!inboxReceipt || (provider === "native" && childTurnId && cloudTask && status === "working" &&
      !childTurnStarted && !reportedReply && !inspection && !cloudPreview && !workerAction && !messageTarget && !messagesApplied)) &&
    (messageTarget === undefined || (provider === "native" && childTurnId && status === "working" &&
      messageTarget !== delegationId && (cloudTask || (providerChildId === delegationId && TurnIdSchema.safeParse(childTurnId).success)) &&
      !childTurnStarted && !reportedReply && !inspection && !cloudPreview && !workerAction && !messagesApplied)) &&
    (undeliveredMessages === undefined || (provider === "native" && childTurnId && cloudTask &&
      (status === "failed" || status === "interrupted") && !reportedReply)) &&
    (!parentDelegationId || ((provider === "native" || provider === "opencode") && parentDelegationId !== delegationId)) &&
    (!workerAction || (provider === "native" && childTurnId && status === "working" &&
      (cloudTask || (providerChildId === delegationId && TurnIdSchema.safeParse(childTurnId).success)) &&
      !childTurnStarted && !reportedReply && !inspection && !messagesApplied && !cloudPreview)) &&
    (messagesApplied === undefined || (provider === "native" && childTurnId && status === "working" &&
      (cloudTask || (providerChildId === delegationId && TurnIdSchema.safeParse(childTurnId).success)) &&
      !childTurnStarted && !reportedReply && !inspection && !cloudPreview)) &&
    (cloudPreview === undefined || (provider === "native" && childTurnId && cloudTask && status === "working" &&
      !reportedReply && !inspection)) &&
    (provider !== "opencode" || childTurnId === undefined || /^[a-f0-9]{64}$/u.test(childTurnId)) &&
    (!childTurnStarted || (childTurnId !== undefined && status === "working")),
  "Invalid child turn evidence");
export type ObservedDelegation = z.infer<typeof ObservedDelegationSchema>;

export function observedDelegationIdentityInput(
  provider: ObservedDelegation["provider"],
  runAttemptId: string,
  providerChildId: string,
): string {
  return JSON.stringify([provider, runAttemptId, providerChildId]);
}
