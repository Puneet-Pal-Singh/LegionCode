import { z } from "zod";
import {
  ApprovalIdSchema, DelegationIdSchema, ItemIdSchema, RunAttemptIdSchema, ThreadIdSchema,
  ToolCallIdSchema, TurnIdSchema, UserIdSchema, WorkspaceIdSchema,
} from "./ids.js";
import { isSubagentSource, WorkerShellCommandSchema } from "./local-subagents.js";

// Only this identity is public. A receipt and action exist solely on the live review channel.
export const WorkerApprovalScopeSchema = z.object({
  userId: UserIdSchema, workspaceId: WorkspaceIdSchema, threadId: ThreadIdSchema,
  turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema, approvalId: ApprovalIdSchema,
  itemId: ItemIdSchema, delegationId: DelegationIdSchema, toolCallId: ToolCallIdSchema,
  childTurnId: z.string().min(1).max(256).regex(/^[^\s\p{Cc}\p{Cf}]+$/u),
  toolName: z.enum(["edit_file", "bash"]),
}).strict();
export type WorkerApprovalScope = z.infer<typeof WorkerApprovalScopeSchema>;

export const WorkerApprovalActionSchema = z.discriminatedUnion("toolName", [
  WorkerShellCommandSchema.extend({ toolName: z.literal("bash") }),
  z.object({
    toolName: z.literal("edit_file"), path: z.string().max(500).refine(isSubagentSource),
    oldText: z.string().min(1).max(16000), newText: z.string().max(16000),
    expectedReplacements: z.literal(1), replaceAll: z.literal(false),
  }).strict(),
]);

export const WorkerApprovalReviewSchema = z.object({
  scope: WorkerApprovalScopeSchema,
  reviewId: z.string().uuid(),
  action: WorkerApprovalActionSchema,
}).strict().refine(value => value.scope.toolName === value.action.toolName);
export type WorkerApprovalReview = z.infer<typeof WorkerApprovalReviewSchema>;
