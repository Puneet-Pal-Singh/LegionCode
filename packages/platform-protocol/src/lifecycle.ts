import {
  HarnessActivityMeasuredPayloadSchema,
  HarnessProviderLimitNotifiedPayloadSchema,
} from "./harness/observation-events.js";
import { ProductModeSchema } from "./permissions.js";
import { z } from "zod";
import {
  EventSequenceSchema,
  JsonRecordSchema,
  ProtocolTimestampSchema,
} from "./common.js";
import { ObservedDelegationSchema } from "./delegation.js";
import { ProtocolErrorSchema, type ProtocolError } from "./errors.js";
import {
  ApprovalIdSchema,
  EventIdSchema,
  ItemIdSchema,
  RunAttemptIdSchema,
  DelegationIdSchema,
  RunIdSchema,
  ThreadIdSchema,
  ToolCallBatchIdSchema,
  ToolCallIdSchema,
  TurnIdSchema,
  WorkspaceIdSchema,
  type ApprovalId,
  type ItemId,
  type RunAttemptId,
  type ToolCallId,
  type TurnId,
} from "./ids.js";

// Version 1 exports only stable lifecycle fields; it has no experimental fields.
export const LIFECYCLE_SCHEMA_VERSION = 1;
export const LifecycleOperationBackendSchema = z.enum(["execution-engine-v1", "cloudflare_agents"]);
export type LifecycleOperationBackend = z.infer<typeof LifecycleOperationBackendSchema>;

export const TurnStatusSchema = z.enum([
  "queued",
  "in_progress",
  "awaiting_approval",
  "completed",
  "interrupted",
  "failed",
]);
export type TurnStatus = z.infer<typeof TurnStatusSchema>;

export const TurnTerminalStatusSchema = z.enum([
  "completed",
  "interrupted",
  "failed",
]);
export type TurnTerminalStatus = z.infer<typeof TurnTerminalStatusSchema>;

export const TurnBlockingKindSchema = z.enum([
  "waiting_for_approval",
  "waiting_for_user_input",
  "retry_scheduled",
]);
export type TurnBlockingKind = z.infer<typeof TurnBlockingKindSchema>;

const UnblockedTurnStateSchema = z.object({ kind: z.literal("none") }).strict();
const ApprovalBlockingStateSchema = z
  .object({
    kind: z.literal("waiting_for_approval"),
    itemId: ItemIdSchema,
    approvalId: ApprovalIdSchema,
  })
  .strict();
const UserInputBlockingStateSchema = z
  .object({
    kind: z.literal("waiting_for_user_input"),
    itemId: ItemIdSchema,
    requestId: z.string().min(1).max(160),
  })
  .strict();
const RetryBlockingStateSchema = z
  .object({
    kind: z.literal("retry_scheduled"),
    runAttemptId: RunAttemptIdSchema,
  })
  .strict();

export const TurnBlockingStateSchema = z.discriminatedUnion("kind", [
  UnblockedTurnStateSchema,
  ApprovalBlockingStateSchema,
  UserInputBlockingStateSchema,
  RetryBlockingStateSchema,
]);
export type TurnBlockingState = z.infer<typeof TurnBlockingStateSchema>;

const CompletedTurnOutcomeSchema = z
  .object({ status: z.literal("completed") })
  .strict();
const InterruptedTurnOutcomeSchema = z
  .object({
    status: z.literal("interrupted"),
    reason: z.string().min(1).max(2_000),
  })
  .strict();
const FailedTurnOutcomeSchema = z
  .object({
    status: z.literal("failed"),
    failure: ProtocolErrorSchema,
    // Explicit Stop still revokes worker authority when shutdown fails.
    stopRequested: z.literal(true).optional(),
  })
  .strict();

export const TurnTerminalOutcomeSchema = z.discriminatedUnion("status", [
  CompletedTurnOutcomeSchema,
  InterruptedTurnOutcomeSchema,
  FailedTurnOutcomeSchema,
]);
export type TurnTerminalOutcome = z.infer<typeof TurnTerminalOutcomeSchema>;

export const RunAttemptStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "interrupted",
  "failed",
]);
export type RunAttemptStatus = z.infer<typeof RunAttemptStatusSchema>;

export const ItemStatusSchema = z.enum([
  "not_started",
  "active",
  "completed",
  "failed",
  "declined",
  "interrupted",
]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const ToolCallStatusSchema = z.enum([
  "not_started",
  "active",
  "completed",
  "failed",
  "declined",
  "interrupted",
]);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

export const ApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "timed_out",
  "cancelled",
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalGrantScopeSchema = z.enum(["matching_in_chat", "workspace_edits_in_chat"]);
export type ApprovalGrantScope = z.infer<typeof ApprovalGrantScopeSchema>;

export const ItemKindSchema = z.enum([
  "user_message",
  "commentary",
  "reasoning",
  "plan",
  "assistant_message",
  "tool_call",
  "command_execution",
  "file_change",
  "git_operation",
  "approval_request",
  "user_input_request",
  "artifact",
  "context_compaction",
  "warning",
]);
export type ItemKind = z.infer<typeof ItemKindSchema>;

const BoundedLifecycleTextSchema = z.string().max(4_000);
const BoundedLifecycleDetailSchema = z.string().max(280);

export const LifecycleToolFamilySchema = z.enum([
  "read",
  "search",
  "shell",
  "edit",
  "git",
  "web",
  "image",
  "skill",
  "browser",
  "mcp",
  "dynamic",
  "generic",
]);
export type LifecycleToolFamily = z.infer<typeof LifecycleToolFamilySchema>;

export const LifecycleToolDisplaySchema = z
  .object({
    title: z.string().min(1).max(160),
    family: LifecycleToolFamilySchema,
    namespace: z.string().min(1).max(160).nullable(),
    inputSummary: BoundedLifecycleDetailSchema.optional(),
    outputSummary: BoundedLifecycleDetailSchema.optional(),
  })
  .strict();
export type LifecycleToolDisplay = z.infer<typeof LifecycleToolDisplaySchema>;

export const AssistantMessageDeltaPayloadSchema = z
  .object({
    phase: z.enum(["commentary", "final_answer"]),
    delta: BoundedLifecycleTextSchema,
  })
  .strict();
export type AssistantMessageDeltaPayload = z.infer<
  typeof AssistantMessageDeltaPayloadSchema
>;

export const ReasoningSummaryDeltaPayloadSchema = z
  .object({
    delta: BoundedLifecycleTextSchema,
    displaySafe: z.literal(true),
  })
  .strict();
export type ReasoningSummaryDeltaPayload = z.infer<
  typeof ReasoningSummaryDeltaPayloadSchema
>;

export const PlanStepSchema = z
  .object({
    stepId: z.string().min(1).max(160),
    title: BoundedLifecycleDetailSchema,
    status: z.enum(["pending", "in_progress", "completed"]),
  })
  .strict();
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanUpdatedPayloadSchema = z
  .object({
    explanation: BoundedLifecycleDetailSchema.nullable(),
    steps: z.array(PlanStepSchema).max(100),
  })
  .strict();
export type PlanUpdatedPayload = z.infer<typeof PlanUpdatedPayloadSchema>;

export const ContextCompactionItemPayloadSchema = z
  .object({
    kind: z.literal("context_compaction"),
    phase: z.enum(["compacting", "compacted", "failed"]),
    mode: z.enum(["automatic", "manual"]),
  })
  .strict();
export type ContextCompactionItemPayload = z.infer<
  typeof ContextCompactionItemPayloadSchema
>;

const NonNegativeTokenSchema = z.number().int().safe().nonnegative();
const NullableNonNegativeTokenSchema = NonNegativeTokenSchema.nullable();

export const ContextMeasurementSourceSchema = z.enum([
  "provider",
  "tokenizer",
  "estimate",
]);
export type ContextMeasurementSource = z.infer<
  typeof ContextMeasurementSourceSchema
>;

export const ContextBudgetSnapshotSchema = z
  .object({
    providerId: z.string().min(1).max(160),
    modelId: z.string().min(1).max(160),
    contextWindowLimit: NonNegativeTokenSchema,
    systemTokens: NullableNonNegativeTokenSchema,
    conversationTokens: NullableNonNegativeTokenSchema,
    toolDefinitionTokens: NullableNonNegativeTokenSchema,
    attachmentTokens: NullableNonNegativeTokenSchema,
    repositoryContextTokens: NullableNonNegativeTokenSchema,
    // Skills are a subset of retained reference tokens.
    skillTokens: NullableNonNegativeTokenSchema.optional(),
    reservedOutputTokens: NonNegativeTokenSchema,
    safetyReserveTokens: NonNegativeTokenSchema,
    effectiveInputBudget: NonNegativeTokenSchema,
    tokensUsed: NonNegativeTokenSchema,
    tokensRemaining: NonNegativeTokenSchema,
    utilizationPercent: z.number().finite().min(0).max(100),
    warningThresholdPercent: z.number().finite().min(0).max(100),
    automaticCompactionThresholdPercent: z.number().finite().min(0).max(100),
    measurementSource: ContextMeasurementSourceSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.tokensRemaining !== value.effectiveInputBudget - value.tokensUsed && value.tokensUsed <= value.effectiveInputBudget) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["tokensRemaining"], message: "tokensRemaining must match the effective input budget" });
    }
    if (value.warningThresholdPercent > value.automaticCompactionThresholdPercent) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["warningThresholdPercent"], message: "warning threshold cannot exceed automatic compaction threshold" });
    }
  });
export type ContextBudgetSnapshot = z.infer<typeof ContextBudgetSnapshotSchema>;

export const UsageMeasurementSourceSchema = z.enum(["provider", "estimate"]);
export const UsageCostSnapshotSchema = z
  .object({
    providerId: z.string().min(1).max(160),
    modelId: z.string().min(1).max(160),
    inputTokens: NonNegativeTokenSchema,
    outputTokens: NonNegativeTokenSchema,
    cachedInputTokens: NullableNonNegativeTokenSchema,
    cacheWriteTokens: NullableNonNegativeTokenSchema.optional(),
    requestEstimate: z.object({
      systemTokens: NonNegativeTokenSchema,
      conversationTokens: NonNegativeTokenSchema,
      toolDefinitionTokens: NonNegativeTokenSchema,
      attachmentTokens: NonNegativeTokenSchema,
      skillTokens: NonNegativeTokenSchema,
      inputTokens: NonNegativeTokenSchema,
    }).strict().optional(),
    reasoningTokens: NullableNonNegativeTokenSchema,
    totalTokens: NonNegativeTokenSchema,
    currentTurnCost: z.number().finite().nonnegative().nullable(),
    cumulativeThreadTokens: NonNegativeTokenSchema,
    cumulativeThreadCost: z.number().finite().nonnegative().nullable(),
    currency: z.string().min(1).max(12),
    measurementSource: UsageMeasurementSourceSchema,
    // Only this side was measured when the aggregate is an estimate.
    reportedSide: z.enum(["input", "output"]).optional(),
  })
  .strict();
export type UsageCostSnapshot = z.infer<typeof UsageCostSnapshotSchema>;

export const ContextCompactionPhaseSchema = z.enum([
  "requested",
  "compacting",
  "compacted",
  "failed",
]);
export type ContextCompactionPhase = z.infer<
  typeof ContextCompactionPhaseSchema
>;
export const CONTEXT_COMPACTION_SUMMARY_MAX_CHARS = 4_000;
export const ContextCompactionPayloadSchema = z
  .object({
    compactionId: z.string().min(1).max(160),
    itemId: ItemIdSchema,
    mode: z.enum(["automatic", "manual"]),
    phase: ContextCompactionPhaseSchema,
    preservedContextReference: z.string().min(1).max(512).nullable(),
    summary: z.string().max(CONTEXT_COMPACTION_SUMMARY_MAX_CHARS).nullable(),
    error: z.string().max(2_000).nullable(),
  })
  .strict();
export type ContextCompactionPayload = z.infer<
  typeof ContextCompactionPayloadSchema
>;

export const CompactTurnRequestSchema = z
  .object({
    runId: RunIdSchema,
    sessionId: z.string().min(1).max(200),
    workspaceId: WorkspaceIdSchema,
    threadId: ThreadIdSchema,
    turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema,
    backend: LifecycleOperationBackendSchema.optional(),
  })
  .strict();
export type CompactTurnRequest = z.infer<typeof CompactTurnRequestSchema>;

export const InterruptSubagentParamsSchema = CompactTurnRequestSchema.omit({ backend: true })
  .extend({ delegationId: DelegationIdSchema, childTurnId: z.string().min(1).max(256) });
export type InterruptSubagentParams = z.infer<typeof InterruptSubagentParamsSchema>;
export const InterruptSubagentResultSchema = z.object({ accepted: z.literal(true) }).strict();
export type InterruptSubagentResult = z.infer<typeof InterruptSubagentResultSchema>;

export const SUBAGENT_MESSAGE_MAX_CHARS = 4000;
export const MessageSubagentResultSchema = InterruptSubagentParamsSchema.extend({
  messageId: z.string().uuid(),
  accepted: z.literal(true),
});
export type MessageSubagentResult = z.infer<typeof MessageSubagentResultSchema>;
export const MessageSubagentParamsSchema = MessageSubagentResultSchema.omit({ accepted: true }).extend({
  text: z.string().max(SUBAGENT_MESSAGE_MAX_CHARS).trim().min(1),
});
export type MessageSubagentParams = z.infer<typeof MessageSubagentParamsSchema>;

// Omit change to read the live policy. Writes compare the revision from that read.
export const TurnPermissionsParamsSchema = CompactTurnRequestSchema.omit({ backend: true })
  .partial({ sessionId: true })
  .extend({
    change: z.object({
      mode: ProductModeSchema,
      expectedRevision: z.number().int().nonnegative(),
    }).strict().optional(),
  });
export type TurnPermissionsParams = z.infer<typeof TurnPermissionsParamsSchema>;
export const TurnPermissionsResultSchema = z.object({
  mode: ProductModeSchema,
  revision: z.number().int().nonnegative(),
}).strict();
export type TurnPermissionsResult = z.infer<typeof TurnPermissionsResultSchema>;

export const CompactTurnResponseSchema = z
  .object({
    turnId: TurnIdSchema,
    accepted: z.boolean(),
    status: z.enum(["unsupported", "requested", "running", "completed", "failed"]),
    itemId: ItemIdSchema.nullable(),
    error: z.string().max(2_000).nullable(),
  })
  .strict();
export type CompactTurnResponse = z.infer<typeof CompactTurnResponseSchema>;

export const LifecycleItemPayloadSchema = z
  .object({
    kind: ItemKindSchema.optional(),
    text: BoundedLifecycleTextSchema.optional(),
    delta: BoundedLifecycleTextSchema.optional(),
    phase: z.enum(["commentary", "final_answer"]).optional(),
    displaySafe: z.literal(true).optional(),
    explanation: BoundedLifecycleDetailSchema.nullable().optional(),
    steps: z.array(PlanStepSchema).max(100).optional(),
    compactionPhase: z.enum(["compacting", "compacted"]).optional(),
    mode: z.enum(["automatic", "manual"]).optional(),
    detail: BoundedLifecycleDetailSchema.optional(),
    toolFamily: LifecycleToolFamilySchema.optional(),
    display: LifecycleToolDisplaySchema.optional(),
    toolName: z.string().trim().min(1).max(160).optional(),
    callBatchId: ToolCallBatchIdSchema.optional(),
    providerMetadata: JsonRecordSchema.optional(),
    parentItemId: ItemIdSchema.optional(),
    input: JsonRecordSchema.optional(),
    output: BoundedLifecycleTextSchema.optional(),
    result: JsonRecordSchema.optional(),
    failure: ProtocolErrorSchema.optional(),
    reason: BoundedLifecycleDetailSchema.optional(),
    status: z.string().min(1).max(80).optional(),
  })
  .strict();
export type LifecycleItemPayload = z.infer<typeof LifecycleItemPayloadSchema>;

export const LifecycleToolCallStartPayloadSchema = LifecycleItemPayloadSchema;
export type LifecycleToolCallStartPayload = z.infer<
  typeof LifecycleToolCallStartPayloadSchema
>;

export const TurnLifecycleSchema = z
  .object({
    turnId: TurnIdSchema,
    threadId: ThreadIdSchema,
    workspaceId: WorkspaceIdSchema,
    /** The latest terminal turn replaced by this edited/recovery turn. */
    revisionOfTurnId: TurnIdSchema.optional(),
    activeRunAttemptId: RunAttemptIdSchema.nullable(),
    status: TurnStatusSchema,
    blockingState: TurnBlockingStateSchema,
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
    terminalOutcome: TurnTerminalOutcomeSchema.nullable(),
    lastSequence: EventSequenceSchema,
  })
  .strict()
  .superRefine(validateTurnLifecycleShape);
export type TurnLifecycle = z.infer<typeof TurnLifecycleSchema>;

export const RunAttemptLifecycleSchema = z
  .object({
    runAttemptId: RunAttemptIdSchema,
    turnId: TurnIdSchema,
    status: RunAttemptStatusSchema,
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
    failure: ProtocolErrorSchema.nullable(),
  })
  .strict()
  .superRefine(validateRunAttemptLifecycleShape);
export type RunAttemptLifecycle = z.infer<typeof RunAttemptLifecycleSchema>;

export const ItemLifecycleSchema = z
  .object({
    itemId: ItemIdSchema,
    turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema,
    kind: ItemKindSchema,
    status: ItemStatusSchema,
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
  })
  .strict()
  .superRefine(validateSettledTimestamp);
export type ItemLifecycle = z.infer<typeof ItemLifecycleSchema>;

export const ToolCallLifecycleSchema = z
  .object({
    toolCallId: ToolCallIdSchema,
    itemId: ItemIdSchema,
    turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema,
    status: ToolCallStatusSchema,
    startedAt: ProtocolTimestampSchema.nullable(),
    completedAt: ProtocolTimestampSchema.nullable(),
  })
  .strict()
  .superRefine(validateSettledTimestamp);
export type ToolCallLifecycle = z.infer<typeof ToolCallLifecycleSchema>;

export const ApprovalLifecycleSchema = z
  .object({
    approvalId: ApprovalIdSchema,
    itemId: ItemIdSchema,
    turnId: TurnIdSchema,
    threadId: ThreadIdSchema,
    status: ApprovalStatusSchema,
    requestedAt: ProtocolTimestampSchema,
    decidedAt: ProtocolTimestampSchema.nullable(),
  })
  .strict()
  .superRefine((approval, context) => {
    const isSettled = isTerminalApprovalStatus(approval.status);
    if (isSettled !== (approval.decidedAt !== null)) {
      addLifecycleSchemaIssue(
        context,
        ["decidedAt"],
        "Approval decidedAt must be present exactly when approval is settled",
      );
    }
  });
export type ApprovalLifecycle = z.infer<typeof ApprovalLifecycleSchema>;

export const LifecycleTransitionSubjectSchema = z.enum([
  "turn",
  "run_attempt",
  "item",
  "tool_call",
  "approval",
  "terminal_settlement",
]);
export type LifecycleTransitionSubject = z.infer<
  typeof LifecycleTransitionSubjectSchema
>;

export class LifecycleTransitionError extends Error {
  readonly code = "illegal_lifecycle_transition" as const;

  constructor(
    readonly subject: LifecycleTransitionSubject,
    readonly from: string,
    readonly to: string,
    readonly reason: string,
  ) {
    super(`Illegal ${subject} transition from ${from} to ${to}: ${reason}`);
    this.name = "LifecycleTransitionError";
  }
}

const TURN_TRANSITIONS = {
  queued: ["in_progress", "interrupted", "failed"],
  in_progress: [
    "in_progress",
    "awaiting_approval",
    "completed",
    "interrupted",
    "failed",
  ],
  awaiting_approval: ["in_progress", "completed", "interrupted", "failed"],
  completed: [],
  interrupted: [],
  failed: [],
} as const satisfies Record<TurnStatus, readonly TurnStatus[]>;

const RUN_ATTEMPT_TRANSITIONS = {
  queued: ["running", "interrupted", "failed"],
  running: ["succeeded", "interrupted", "failed"],
  succeeded: [],
  interrupted: [],
  failed: [],
} as const satisfies Record<RunAttemptStatus, readonly RunAttemptStatus[]>;

const ITEM_TRANSITIONS = {
  not_started: ["active"],
  active: ["completed", "failed", "declined", "interrupted"],
  completed: [],
  failed: [],
  declined: [],
  interrupted: [],
} as const satisfies Record<ItemStatus, readonly ItemStatus[]>;

const APPROVAL_TRANSITIONS = {
  pending: ["approved", "denied", "timed_out", "cancelled"],
  approved: [],
  denied: [],
  timed_out: [],
  cancelled: [],
} as const satisfies Record<ApprovalStatus, readonly ApprovalStatus[]>;

function transition<TState extends string>(
  subject: LifecycleTransitionSubject,
  transitions: Readonly<Record<TState, readonly TState[]>>,
  from: TState,
  to: TState,
): TState {
  if (!transitions[from].includes(to)) {
    throw new LifecycleTransitionError(
      subject,
      from,
      to,
      "the target state is not legal from the current state",
    );
  }
  return to;
}

export function transitionTurnStatus(
  from: TurnStatus,
  to: TurnStatus,
): TurnStatus {
  return transition("turn", TURN_TRANSITIONS, from, to);
}

export function transitionRunAttemptStatus(
  from: RunAttemptStatus,
  to: RunAttemptStatus,
): RunAttemptStatus {
  return transition("run_attempt", RUN_ATTEMPT_TRANSITIONS, from, to);
}

export function transitionItemStatus(
  from: ItemStatus,
  to: ItemStatus,
): ItemStatus {
  return transition("item", ITEM_TRANSITIONS, from, to);
}

export function transitionToolCallStatus(
  from: ToolCallStatus,
  to: ToolCallStatus,
): ToolCallStatus {
  return transition("tool_call", ITEM_TRANSITIONS, from, to);
}

export function transitionApprovalStatus(
  from: ApprovalStatus,
  to: ApprovalStatus,
): ApprovalStatus {
  return transition("approval", APPROVAL_TRANSITIONS, from, to);
}

export function isTerminalTurnStatus(
  status: TurnStatus,
): status is TurnTerminalStatus {
  return TurnTerminalStatusSchema.safeParse(status).success;
}

export function isTerminalItemStatus(status: ItemStatus): boolean {
  return status !== "not_started" && status !== "active";
}

export function isTerminalApprovalStatus(status: ApprovalStatus): boolean {
  return status !== "pending";
}

export interface TerminalSettlementInput {
  readonly turnStatus: TurnStatus;
  readonly terminalOutcome: TurnTerminalOutcome | null;
  readonly blockingState: TurnBlockingState;
  readonly itemStatuses: Readonly<Record<string, ItemStatus>>;
  readonly approvalStatuses: Readonly<Record<string, ApprovalStatus>>;
}

export function validateTerminalSettlement(
  input: TerminalSettlementInput,
): void {
  if (!isTerminalTurnStatus(input.turnStatus)) {
    throw settlementError(input.turnStatus, "terminal", "turn is not terminal");
  }
  if (!input.terminalOutcome) {
    throw settlementError(
      input.turnStatus,
      "terminal",
      "terminal outcome is required",
    );
  }
  if (input.terminalOutcome.status !== input.turnStatus) {
    throw settlementError(
      input.turnStatus,
      input.terminalOutcome.status,
      "terminal outcome must match the turn status",
    );
  }
  if (input.blockingState.kind !== "none") {
    throw settlementError(
      input.turnStatus,
      "terminal",
      "blocking state must be cleared",
    );
  }
  assertAllSettled(
    input.turnStatus,
    input.itemStatuses,
    isTerminalItemStatus,
    "item",
  );
  assertAllSettled(
    input.turnStatus,
    input.approvalStatuses,
    isTerminalApprovalStatus,
    "approval",
  );
}

function assertAllSettled<TState extends string>(
  turnStatus: TurnStatus,
  states: Readonly<Record<string, TState>>,
  isSettled: (status: TState) => boolean,
  label: string,
): void {
  const unsettled = Object.entries(states).find(
    ([, status]) => !isSettled(status),
  );
  if (unsettled) {
    throw settlementError(
      turnStatus,
      "terminal",
      `${label} ${unsettled[0]} remains ${unsettled[1]}`,
    );
  }
}

function settlementError(
  from: string,
  to: string,
  reason: string,
): LifecycleTransitionError {
  return new LifecycleTransitionError("terminal_settlement", from, to, reason);
}

function validateTurnLifecycleShape(
  turn: {
    status: TurnStatus;
    blockingState: TurnBlockingState;
    completedAt: string | null;
    terminalOutcome: TurnTerminalOutcome | null;
  },
  context: z.RefinementCtx,
): void {
  const isTerminal = isTerminalTurnStatus(turn.status);
  if (isTerminal !== (turn.completedAt !== null)) {
    addLifecycleSchemaIssue(
      context,
      ["completedAt"],
      "Turn completedAt must be present exactly when the turn is terminal",
    );
  }
  if (isTerminal !== (turn.terminalOutcome !== null)) {
    addLifecycleSchemaIssue(
      context,
      ["terminalOutcome"],
      "Turn terminalOutcome must be present exactly when the turn is terminal",
    );
  }
  if (turn.terminalOutcome && turn.terminalOutcome.status !== turn.status) {
    addLifecycleSchemaIssue(
      context,
      ["terminalOutcome", "status"],
      "Turn terminalOutcome status must match turn status",
    );
  }
  if (isTerminal && turn.blockingState.kind !== "none") {
    addLifecycleSchemaIssue(
      context,
      ["blockingState"],
      "Terminal turns cannot remain blocked",
    );
  }
}

function validateRunAttemptLifecycleShape(
  attempt: {
    status: RunAttemptStatus;
    completedAt: string | null;
    failure: ProtocolError | null;
  },
  context: z.RefinementCtx,
): void {
  const isTerminal = !["queued", "running"].includes(attempt.status);
  if (isTerminal !== (attempt.completedAt !== null)) {
    addLifecycleSchemaIssue(
      context,
      ["completedAt"],
      "Run attempt completedAt must be present exactly when the attempt is terminal",
    );
  }
  if ((attempt.status === "failed") !== (attempt.failure !== null)) {
    addLifecycleSchemaIssue(
      context,
      ["failure"],
      "Run attempt failure must be present exactly when the attempt failed",
    );
  }
}

function validateSettledTimestamp(
  value: { status: ItemStatus; completedAt: string | null },
  context: z.RefinementCtx,
): void {
  if (isTerminalItemStatus(value.status) !== (value.completedAt !== null)) {
    addLifecycleSchemaIssue(
      context,
      ["completedAt"],
      "completedAt must be present exactly when the lifecycle is settled",
    );
  }
}

function addLifecycleSchemaIssue(
  context: z.RefinementCtx,
  path: Array<string | number>,
  message: string,
): void {
  context.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

export const LifecycleEventTypeSchema = z.enum([
  "thread.created",
  "thread.updated",
  "thread.archived",
  "turn.queued",
  "turn.started",
  "turn.input.accepted",
  "turn.input.applied",
  "turn.blocking_changed",
  "turn.completed",
  "turn.interrupted",
  "turn.failed",
  "run_attempt.started",
  "run_attempt.succeeded",
  "run_attempt.interrupted",
  "run_attempt.failed",
  "item.started",
  "item.updated",
  "item.completed",
  "item.failed",
  "item.declined",
  "item.interrupted",
  "tool_call.started",
  "assistant_message.delta",
  "reasoning.summary_delta",
  "plan.updated",
  "tool_call.input_delta",
  "tool_call.output_delta",
  "tool_call.completed",
  "tool_call.failed",
  "tool_call.declined",
  "tool_call.interrupted",
  "command_execution.output_delta",
  "file_change.patch_updated",
  "context_budget.updated",
  "usage.updated",
  "delegation.observed",
  "harness.activity_measured",
  "harness.provider_limit_notified",
  "context_compaction.requested",
  "context_compaction.started",
  "context_compaction.completed",
  "context_compaction.failed",
  "turn.diff_updated",
  "approval.requested",
  "approval.decided",
  "user_input.requested",
  "user_input.responded",
  "request.resolved",
  "workspace.snapshot_captured",
  "workspace.snapshot_unavailable",
  "workspace.state_changed",
  "artifact.created",
  "artifact.finalized",
  "hook.invocation.started",
  "hook.invocation.completed",
  "hook.invocation.failed",
  "hook.invocation.timed_out",
  "hook.invocation.cancelled",
]);
export type LifecycleEventType = z.infer<typeof LifecycleEventTypeSchema>;

export const LifecycleEventProducerSchema = z
  .object({
    kind: z.literal("runtime_kernel"),
    id: z.string().min(1).max(160),
  })
  .strict();
export type LifecycleEventProducer = z.infer<
  typeof LifecycleEventProducerSchema
>;

const LifecycleEventEnvelopeShape = {
  eventId: EventIdSchema,
  threadId: ThreadIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  sequence: EventSequenceSchema,
  idempotencyKey: z.string().min(1).max(200),
  producer: LifecycleEventProducerSchema,
  schemaVersion: z.literal(LIFECYCLE_SCHEMA_VERSION),
  createdAt: ProtocolTimestampSchema,
} as const;

const ItemLifecycleEventTypeSchema = z.enum([
  "item.started",
  "item.updated",
  "assistant_message.delta",
  "reasoning.summary_delta",
  "plan.updated",
  "command_execution.output_delta",
  "file_change.patch_updated",
]);

const ItemLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: ItemLifecycleEventTypeSchema,
    payload: LifecycleItemPayloadSchema,
  })
  .strict();

const ItemCompletedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: z.literal("item.completed"),
    payload: z.object({ result: JsonRecordSchema }).strict(),
  })
  .strict();

const ItemFailedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: z.literal("item.failed"),
    payload: z.object({ failure: ProtocolErrorSchema }).strict(),
  })
  .strict();

const ItemDeclinedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: z.literal("item.declined"),
    payload: z.object({ reason: z.string().min(1).max(2_000) }).strict(),
  })
  .strict();

const ItemInterruptedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: z.literal("item.interrupted"),
    payload: z.object({ reason: z.string().min(1).max(2_000) }).strict(),
  })
  .strict();

const ToolCallLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.enum([
      "tool_call.input_delta",
      "tool_call.output_delta",
    ]),
    payload: LifecycleItemPayloadSchema,
  })
  .strict();

const ToolCallStartedLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.literal("tool_call.started"),
    payload: LifecycleToolCallStartPayloadSchema,
  })
  .strict();

const ToolCallCompletedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.literal("tool_call.completed"),
    payload: z.object({
      result: JsonRecordSchema,
      toolName: z.string().trim().min(1).max(160).optional(),
      callBatchId: ToolCallBatchIdSchema.optional(),
    }).strict(),
  })
  .strict();

const ToolCallFailedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.literal("tool_call.failed"),
    payload: z.object({
      failure: ProtocolErrorSchema,
      toolName: z.string().trim().min(1).max(160).optional(),
      callBatchId: ToolCallBatchIdSchema.optional(),
    }).strict(),
  })
  .strict();

const ToolCallDeclinedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.literal("tool_call.declined"),
    payload: z.object({
      reason: z.string().min(1).max(2_000),
      toolName: z.string().trim().min(1).max(160).optional(),
      callBatchId: ToolCallBatchIdSchema.optional(),
    }).strict(),
  })
  .strict();

const ToolCallInterruptedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    toolCallId: ToolCallIdSchema,
    type: z.literal("tool_call.interrupted"),
    payload: z.object({
      reason: z.string().min(1).max(2_000),
      toolName: z.string().trim().min(1).max(160).optional(),
      callBatchId: ToolCallBatchIdSchema.optional(),
    }).strict(),
  })
  .strict();

const ApprovalLifecycleEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...LifecycleEventEnvelopeShape,
      itemId: ItemIdSchema,
      approvalId: ApprovalIdSchema,
      type: z.literal("approval.requested"),
      payload: JsonRecordSchema,
    })
    .strict(),
  z
    .object({
      ...LifecycleEventEnvelopeShape,
      itemId: ItemIdSchema,
      approvalId: ApprovalIdSchema,
      type: z.literal("approval.decided"),
      payload: z
        .object({
          status: ApprovalStatusSchema.exclude(["pending"]),
          grantScope: ApprovalGrantScopeSchema.optional(),
        })
        .passthrough()
        .superRefine((payload, context) => {
          if (payload.grantScope && payload.status !== "approved") {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: "Approval grants require an approved decision",
              path: ["grantScope"],
            });
          }
        }),
    })
    .strict(),
]);

const RequestIdSchema = z.string().min(1).max(160);
const RequestLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    requestId: RequestIdSchema,
    type: z.enum([
      "user_input.requested",
      "user_input.responded",
      "request.resolved",
    ]),
    payload: JsonRecordSchema,
  })
  .strict();

const TurnCompletedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("turn.completed"),
    payload: z
      .object({
        outcome: z.object({ status: z.literal("completed") }).strict(),
      })
      .strict(),
  })
  .strict();

const TurnInterruptedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("turn.interrupted"),
    payload: z
      .object({
        outcome: InterruptedTurnOutcomeSchema,
      })
      .strict(),
  })
  .strict();

const TurnFailedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("turn.failed"),
    payload: z
      .object({
        outcome: FailedTurnOutcomeSchema,
      })
      .strict(),
  })
  .strict();

const ContextBudgetUpdatedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("context_budget.updated"),
    payload: z.object({ snapshot: ContextBudgetSnapshotSchema }).strict(),
  })
  .strict();

const UsageUpdatedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("usage.updated"),
    payload: z.object({ usage: UsageCostSnapshotSchema }).strict(),
  })
  .strict();

const HarnessActivityMeasuredEventSchema = z.object({
  ...LifecycleEventEnvelopeShape,
  type: z.literal("harness.activity_measured"),
  payload: HarnessActivityMeasuredPayloadSchema,
}).strict();
const HarnessProviderLimitNotifiedEventSchema = z.object({
  ...LifecycleEventEnvelopeShape,
  type: z.literal("harness.provider_limit_notified"),
  payload: HarnessProviderLimitNotifiedPayloadSchema,
}).strict();

const ContextCompactionLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema,
    type: z.enum([
      "context_compaction.requested",
      "context_compaction.started",
      "context_compaction.completed",
      "context_compaction.failed",
    ]),
    payload: ContextCompactionPayloadSchema,
  })
  .strict();

export const TurnStartedPayloadSchema = z
  .object({
    revisionOfTurnId: TurnIdSchema.optional(),
    continuationOfTurnId: TurnIdSchema.optional(),
    originalPromptId: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.continuationOfTurnId === undefined) !== (value.originalPromptId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Continuation turn and original prompt identity must be supplied together.",
        path: ["originalPromptId"],
      });
    }
  });
export type TurnStartedPayload = z.infer<typeof TurnStartedPayloadSchema>;

const TurnStartedLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema.optional(),
    type: z.literal("turn.started"),
    payload: TurnStartedPayloadSchema,
  })
  .strict();

export const TurnInputAcceptedPayloadSchema = z.object({
  inputId: z.string().trim().min(1).max(200),
  clientInputId: z.string().trim().min(1).max(200),
  transcriptMessageId: z.string().trim().min(1).max(200),
}).strict();
export type TurnInputAcceptedPayload = z.infer<typeof TurnInputAcceptedPayloadSchema>;

export const TurnInputAppliedPayloadSchema = z.object({
  inputId: z.string().trim().min(1).max(200),
  acceptedSequence: EventSequenceSchema,
  modelStep: z.number().int().positive().safe(),
  contextRevision: z.number().int().nonnegative().safe(),
}).strict();
export type TurnInputAppliedPayload = z.infer<typeof TurnInputAppliedPayloadSchema>;

const TurnInputLifecycleEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("turn.input.accepted"),
    payload: TurnInputAcceptedPayloadSchema,
  }).strict(),
  z.object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("turn.input.applied"),
    payload: TurnInputAppliedPayloadSchema,
  }).strict(),
]);

export const RunExecutionCapabilitySchema = z.enum(["repository", "conversation", "folder_read_only"]);

const RunAttemptStartedLifecycleEventSchema = z.object({
  ...LifecycleEventEnvelopeShape,
  itemId: ItemIdSchema.optional(),
  type: z.literal("run_attempt.started"),
  payload: JsonRecordSchema.and(z.object({
    executionCapability: RunExecutionCapabilitySchema.optional(),
  })),
}).strict();

const TurnLifecycleEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    itemId: ItemIdSchema.optional(),
    type: LifecycleEventTypeSchema.exclude([
      ...ItemLifecycleEventTypeSchema.options,
      "tool_call.started",
      "tool_call.input_delta",
      "tool_call.output_delta",
      "tool_call.completed",
      "tool_call.failed",
      "tool_call.declined",
      "tool_call.interrupted",
      "approval.requested",
      "approval.decided",
      "user_input.requested",
      "user_input.responded",
      "request.resolved",
      "item.completed",
      "item.failed",
      "item.declined",
      "item.interrupted",
      "turn.completed",
      "turn.interrupted",
      "turn.failed",
      "turn.started",
      "run_attempt.started",
      "turn.input.accepted",
      "turn.input.applied",
      "context_budget.updated",
      "usage.updated",
      "delegation.observed",
      "harness.activity_measured",
      "harness.provider_limit_notified",
      "context_compaction.requested",
      "context_compaction.started",
      "context_compaction.completed",
      "context_compaction.failed",
    ]),
    payload: JsonRecordSchema,
  })
  .strict();

export const DelegationObservedEventSchema = z
  .object({
    ...LifecycleEventEnvelopeShape,
    type: z.literal("delegation.observed"),
    payload: ObservedDelegationSchema,
  })
  .strict()
  .refine(({ payload: { reviewChild }, threadId, turnId, runAttemptId }) =>
    !reviewChild || (reviewChild.threadId !== threadId && reviewChild.turnId !== turnId &&
      reviewChild.runAttemptId !== runAttemptId),
  "Reviewer admission must be distinct from its parent");

export const LifecycleEventSchema = z.union([
  DelegationObservedEventSchema,
  ItemLifecycleEventSchema,
  ItemCompletedEventSchema,
  ItemFailedEventSchema,
  ItemDeclinedEventSchema,
  ItemInterruptedEventSchema,
  TurnStartedLifecycleEventSchema,
  RunAttemptStartedLifecycleEventSchema,
  TurnInputLifecycleEventSchema,
  ToolCallStartedLifecycleEventSchema,
  ToolCallLifecycleEventSchema,
  ToolCallCompletedEventSchema,
  ToolCallFailedEventSchema,
  ToolCallDeclinedEventSchema,
  ToolCallInterruptedEventSchema,
  ApprovalLifecycleEventSchema,
  RequestLifecycleEventSchema,
  ContextBudgetUpdatedEventSchema,
  UsageUpdatedEventSchema,
  HarnessActivityMeasuredEventSchema,
  HarnessProviderLimitNotifiedEventSchema,
  ContextCompactionLifecycleEventSchema,
  TurnCompletedEventSchema,
  TurnInterruptedEventSchema,
  TurnFailedEventSchema,
  TurnLifecycleEventSchema,
]);
export type LifecycleEvent = z.infer<typeof LifecycleEventSchema>;

export interface TurnLifecycleState {
  readonly turnId: TurnId;
  readonly revisionOfTurnId?: TurnId;
  readonly status: TurnStatus;
  readonly blockingState: TurnBlockingState;
  readonly terminalOutcome: TurnTerminalOutcome | null;
  readonly runAttempts: Readonly<Record<RunAttemptId, RunAttemptStatus>>;
  readonly items: Readonly<Record<ItemId, ItemStatus>>;
  readonly toolCalls: Readonly<Record<ToolCallId, ToolCallStatus>>;
  readonly approvals: Readonly<Record<ApprovalId, ApprovalStatus>>;
  readonly lastSequence: number;
}

export function assertNextLifecycleSequence(
  state: Pick<TurnLifecycleState, "lastSequence">,
  nextSequence: number,
): void {
  if (nextSequence !== state.lastSequence + 1) {
    throw new LifecycleTransitionError(
      "turn",
      String(state.lastSequence),
      String(nextSequence),
      "lifecycle event sequence must be contiguous and monotonic",
    );
  }
}

export function assertTurnAcceptsLifecycleEvent(
  status: TurnStatus,
  eventType: LifecycleEventType,
): void {
  if (isTerminalTurnStatus(status)) {
    throw new LifecycleTransitionError(
      "turn",
      status,
      eventType,
      "terminal turns cannot accept lifecycle events",
    );
  }
}

export interface ApprovalDecisionInput {
  readonly approvalId: ApprovalId;
  readonly status: ApprovalStatus;
}

export interface ToolCallTransitionInput {
  readonly toolCallId: ToolCallId;
  readonly status: ToolCallStatus;
}

export interface LifecycleFailure {
  readonly failure: ProtocolError;
}
