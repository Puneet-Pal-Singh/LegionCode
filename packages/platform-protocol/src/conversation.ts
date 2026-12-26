import { HarnessKindSchema } from "./harness/kind.js";
import { HarnessAdmissionSelectionSchema } from "./harness/selection.js";
import { z } from "zod";
import { LifecycleToolDisplaySchema, RunExecutionCapabilitySchema } from "./lifecycle.js";
import {
  BranchIdSchema,
  EventSequenceSchema,
  JsonRecordSchema,
  ProtocolTimestampSchema,
} from "./common.js";
import {
  ArtifactKindSchema,
  ArtifactPayloadRefSchema,
  type ArtifactKind,
  type ArtifactPayloadRef,
} from "./artifacts.js";
import {
  ArtifactIdSchema,
  ItemIdSchema,
  ModelIdSchema,
  PermissionProfileIdSchema,
  ProviderIdSchema,
  RunIdSchema,
  RunAttemptIdSchema,
  ThreadIdSchema,
  ToolCallBatchIdSchema,
  ToolCallIdSchema,
  TurnIdSchema,
  UserIdSchema,
  WorkerIdSchema,
  WorkspaceIdSchema,
} from "./ids.js";

export const ThreadStatusSchema = z.enum(["active", "archived"]);
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;

export const ThreadTerminalActivitySchema = z.object({
  turnId: TurnIdSchema,
  finishedAt: ProtocolTimestampSchema,
  outcome: z.enum(["completed", "failed", "stopped"]),
}).strict();
export type ThreadTerminalActivity = z.infer<typeof ThreadTerminalActivitySchema>;

const ThreadWorkingActivitySchema = z.object({
  turnId: TurnIdSchema,
  blocking: z.enum(["none", "waiting_for_approval", "waiting_for_user_input"]),
}).strict();

const ThreadActivitySchema = z.union([ThreadTerminalActivitySchema, ThreadWorkingActivitySchema]);

export const ThreadActivityReviewSchema = z.object({
  turnId: TurnIdSchema,
  settledAt: ProtocolTimestampSchema,
}).strict();

export const ThreadTitleSourceSchema = z.enum([
  "user",
  "preview",
  "generated",
  "imported",
  "none",
]);
export type ThreadTitleSource = z.infer<typeof ThreadTitleSourceSchema>;

export const ThreadTitleStatusSchema = z.enum(["pending", "ready", "failed"]);
export type ThreadTitleStatus = z.infer<typeof ThreadTitleStatusSchema>;

export const RunStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunModeSchema = z.enum([
  "ask",
  "auto_edit",
  "review",
  "plan",
]);
export type RunMode = z.infer<typeof RunModeSchema>;

export const TurnStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type TurnStatus = z.infer<typeof TurnStatusSchema>;

export const ThreadItemTypeSchema = z.enum([
  "user_message",
  "assistant_message",
  "reasoning_summary",
  "tool_call",
  "tool_result",
  "approval_request",
  "approval_decision",
  "file_change",
  "git_operation",
  "artifact_reference",
  "context_compaction",
  "system_marker",
]);
export type ThreadItemType = z.infer<typeof ThreadItemTypeSchema>;

const GenericThreadItemTypeSchema = z.enum([
  "user_message",
  "assistant_message",
  "reasoning_summary",
  "tool_result",
  "approval_request",
  "approval_decision",
  "file_change",
  "git_operation",
  "context_compaction",
  "system_marker",
]);

export const ThreadItemRoleSchema = z.enum([
  "user",
  "assistant",
  "system",
  "tool",
  "runtime",
]);
export type ThreadItemRole = z.infer<typeof ThreadItemRoleSchema>;

export const ThreadItemStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type ThreadItemStatus = z.infer<typeof ThreadItemStatusSchema>;

export const ActivityContextSchema = z.object({
  role: z.literal("explore").optional(),
  harness: z.union([z.literal("native"), HarnessKindSchema]).optional(),
  environmentName: z.string().trim().min(1).max(80).regex(/^[^\r\n]+$/).optional(),
}).strict();
export type ActivityContext = z.infer<typeof ActivityContextSchema>;

export const ThreadSchema = z
  .object({
    id: ThreadIdSchema,
    parentThreadId: ThreadIdSchema.optional(),
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema,
    title: z.string().min(1).max(300),
    titleSource: ThreadTitleSourceSchema,
    titleVersion: z.number().int().positive().default(1),
    titleStatus: ThreadTitleStatusSchema.default("ready"),
    lastTerminalTurnId: TurnIdSchema.nullable().default(null),
    activity: ThreadActivitySchema.optional(),
    activityContext: ActivityContextSchema.optional(),
    activityReview: ThreadActivityReviewSchema.nullable().optional(),
    status: ThreadStatusSchema,
    pinnedAt: ProtocolTimestampSchema.nullable(),
    archivedAt: ProtocolTimestampSchema.nullable(),
    activeRunId: RunIdSchema.nullable(),
    activeLeafItemId: ItemIdSchema.nullable(),
    createdAt: ProtocolTimestampSchema,
    updatedAt: ProtocolTimestampSchema,
    lastEventSequence: EventSequenceSchema,
  })
  .strict();
export type Thread = z.infer<typeof ThreadSchema>;

export const RunSchema = z
  .object({
    harnessSelection: HarnessAdmissionSelectionSchema.optional(),
    id: RunIdSchema,
    threadId: ThreadIdSchema,
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema,
    status: RunStatusSchema,
    mode: RunModeSchema,
    providerId: ProviderIdSchema,
    modelId: ModelIdSchema,
    workerId: WorkerIdSchema,
    permissionProfileId: PermissionProfileIdSchema,
    executionCapability: RunExecutionCapabilitySchema.optional(),
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
    createdAt: ProtocolTimestampSchema,
    updatedAt: ProtocolTimestampSchema,
    lastEventSequence: EventSequenceSchema,
  })
  .strict();
export type Run = z.infer<typeof RunSchema>;

export const TurnSchema = z
  .object({
    id: TurnIdSchema,
    threadId: ThreadIdSchema,
    runId: RunIdSchema,
    parentTurnId: TurnIdSchema.nullable(),
    status: TurnStatusSchema,
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
    createdAt: ProtocolTimestampSchema,
    updatedAt: ProtocolTimestampSchema,
    lastEventSequence: EventSequenceSchema,
  })
  .strict();
export type Turn = z.infer<typeof TurnSchema>;

export const ToolCallItemContentSchema = z
  .object({
    toolCallId: ToolCallIdSchema,
    toolName: z.string().min(1).max(160),
    input: JsonRecordSchema,
    callBatchId: ToolCallBatchIdSchema.optional(),
    display: LifecycleToolDisplaySchema.optional(),
  })
  .strict();
export type ToolCallItemContent = z.infer<
  typeof ToolCallItemContentSchema
>;

export const ArtifactReferenceItemContentSchema = z
  .object({
    artifactId: ArtifactIdSchema,
    kind: ArtifactKindSchema,
    label: z.string().min(1).max(240),
    payloadRef: ArtifactPayloadRefSchema,
    metadata: JsonRecordSchema,
  })
  .strict();
export type ArtifactReferenceItemContent = z.infer<
  typeof ArtifactReferenceItemContentSchema
>;

export type ArtifactReferenceKind = ArtifactKind;
export type ArtifactReferencePayloadRef = ArtifactPayloadRef;

const ThreadItemBaseShape = {
  id: ItemIdSchema,
  threadId: ThreadIdSchema,
  runId: RunIdSchema.nullable(),
  turnId: TurnIdSchema.nullable(),
  parentItemId: ItemIdSchema.nullable(),
  branchId: BranchIdSchema.nullable(),
  role: ThreadItemRoleSchema,
  status: ThreadItemStatusSchema,
  createdAt: ProtocolTimestampSchema,
  completedAt: ProtocolTimestampSchema.nullable(),
  eventSequence: EventSequenceSchema,
} as const;

const GenericThreadItemSchema = z
  .object({
    ...ThreadItemBaseShape,
    type: GenericThreadItemTypeSchema,
    content: JsonRecordSchema,
  })
  .strict();

const ToolCallThreadItemSchema = z
  .object({
    ...ThreadItemBaseShape,
    type: z.literal("tool_call"),
    content: ToolCallItemContentSchema,
  })
  .strict();

const ArtifactReferenceThreadItemSchema = z
  .object({
    ...ThreadItemBaseShape,
    type: z.literal("artifact_reference"),
    content: ArtifactReferenceItemContentSchema,
  })
  .strict();

export const ThreadItemSchema = z.discriminatedUnion("type", [
  GenericThreadItemSchema,
  ToolCallThreadItemSchema,
  ArtifactReferenceThreadItemSchema,
]);
export type ThreadItem = z.infer<typeof ThreadItemSchema>;

export const RunItemSchema = ThreadItemSchema.and(z.object({
  runId: RunIdSchema,
  turnId: TurnIdSchema,
}));
export type RunItem = z.infer<typeof RunItemSchema>;

/** Runtime-created canonical records accepted together before local execution. */
export const TurnAdmissionSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(200),
  run: RunSchema,
  turn: TurnSchema,
  runAttemptId: RunAttemptIdSchema,
  userMessage: ThreadItemSchema,
}).strict().superRefine(({ run, turn, userMessage }, context) => {
  const issue = (path: string[], message: string) => context.addIssue({
    code: z.ZodIssueCode.custom, path, message,
  });
  if (turn.runId !== run.id) issue(["turn", "runId"], "Turn must belong to the admitted Run");
  if (turn.threadId !== run.threadId) issue(["turn", "threadId"], "Turn must belong to the admitted Thread");
  if (userMessage.threadId !== run.threadId || userMessage.runId !== run.id || userMessage.turnId !== turn.id) {
    issue(["userMessage"], "Prompt must match the admitted Thread, Run and Turn");
  }
  if (userMessage.type !== "user_message" || userMessage.role !== "user" || userMessage.status !== "completed") {
    issue(["userMessage"], "Admission requires a completed user message");
  }
  if (!["queued", "running"].includes(run.status) || !["queued", "running"].includes(turn.status)) {
    issue(["turn"], "Admission requires an unfinished Run and Turn");
  }
});
export type TurnAdmission = z.infer<typeof TurnAdmissionSchema>;
