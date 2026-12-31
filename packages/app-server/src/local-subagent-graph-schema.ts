import {
  MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS,
  LocalSubagentAssignmentSchema, ApprovalIdSchema, DelegationIdSchema, ModelIdSchema, EventIdSchema, ItemIdSchema, RunAttemptIdSchema,
  RunIdSchema, ThreadIdSchema, TurnIdSchema, WorkspaceIdSchema,
  ReadLifecycleEventChunkRequestSchema, ReplayLifecycleEventsRequestSchema,
} from "@repo/platform-protocol";
import { z } from "zod";

export const LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES = 32 * 1024;
export const LOCAL_SUBAGENT_REQUESTS_MAX_RESPONSE_BYTES = 48 * 1024;
const graphCapacity = 24;
const requestCapacity = 32;
export const LOCAL_SUBAGENT_EMBEDDED_REQUEST_LIMIT = 2;
const sequence = z.number().int().nonnegative().safe();
const selector = z.object({
  workspaceId: WorkspaceIdSchema,
  threadId: ThreadIdSchema,
  runId: RunIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
}).strict();
const cursor = z.object({
  root: TurnIdSchema,
  attemptId: RunAttemptIdSchema,
  revision: sequence.positive(),
  turnId: TurnIdSchema,
}).strict();
const graphValidator = z.string().regex(/^[a-f0-9]{48}$/u);
const requestCursor = cursor.extend({ sequence: sequence.positive() });
export const LocalSubagentGraphParamsSchema = selector.extend({
  limit: z.number().int().min(1).max(graphCapacity),
  after: cursor.nullable(),
  validator: graphValidator.nullable().optional(),
  includeRequests: z.literal(true).optional(),
});
export const LocalSubagentRequestsParamsSchema = selector.extend({
  limit: z.number().int().min(1).max(requestCapacity),
  after: requestCursor.nullable(),
});

const member = z.object({
  scope: selector,
  sequence,
  latestEventId: EventIdSchema.nullable(),
  executionEvidence: z.enum(["bound", "started", "evicted", "attempt_terminal", "completed", "failed", "interrupted"]),
}).strict();
const stale = z.object({ status: z.literal("stale") }).strict();
const unavailable = z.object({ status: z.literal("unavailable") }).strict();
const requestRef = z.object({ turnId: TurnIdSchema, itemId: ItemIdSchema, eventId: EventIdSchema, sequence: sequence.positive() }).strict();
const requestRows = z.array(z.discriminatedUnion("kind", [
  requestRef.extend({ kind: z.literal("approval"), requestId: ApprovalIdSchema }),
  requestRef.extend({ kind: z.literal("user_input"), requestId: z.string().min(1).max(160) }),
]));
const requestPage = z.object({
  status: z.literal("available"),
  revision: sequence.positive(),
  coverage: z.object({ rootAfterSequence: sequence, childrenAfterSequence: z.literal(0) }).strict(),
  requests: requestRows.max(requestCapacity),
  next: requestCursor.nullable(),
}).strict();
export const LocalSubagentRequestsResultSchema = z.discriminatedUnion("status", [stale, unavailable, requestPage]);
const embeddedRequests = z.discriminatedUnion("status", [
  stale, unavailable, requestPage.extend({ requests: requestRows.max(LOCAL_SUBAGENT_EMBEDDED_REQUEST_LIMIT) }),
]);

const operationId = z.string().regex(/^[1-9][0-9]{0,15}$/u);
const operation = z.union([
  z.object({
    id: operationId,
    tool: z.enum(["read_file", "list_files", "glob", "grep"]),
    state: z.enum(["running", "completed", "failed", "denied", "interrupted"]),
  }).strict(),
  z.object({
    id: operationId,
    tool: z.enum(["request_edit", "request_verification", "request_shell"]),
    state: z.enum(["running", "completed", "failed", "interrupted"]),
    checkout: z.literal("private").optional(),
  }).strict(),
]);
const receiptCount = sequence.max(96);
const nestedWorker = z.object({
  ownerTurnId: TurnIdSchema,
  inspections: z.array(operation).max(16),
  delivery: z.object({
    queued: receiptCount, applied: receiptCount, cancelled: receiptCount, uncertain: receiptCount,
  }).strict().refine(counts => Object.values(counts).reduce((sum, count) => sum + count, 0) <= 96),
  undeliveredMessages: sequence.min(1).max(4).optional(),
  parentDelegationId: DelegationIdSchema,
  delegationId: DelegationIdSchema,
  name: z.string().min(1).max(256),
  status: z.enum(["working", "completed", "failed", "interrupted", "unknown"]),
  reportedModel: z.string().min(1).max(192).nullable(),
  reportedReasoningEffort: z.string().max(48).optional(),
  startedAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
  sequence: z.number().int().positive().safe(),
}).strict();

const graphResult = z.discriminatedUnion("status", [
  stale, unavailable,
  z.object({ status: z.literal("unchanged"), revision: sequence.positive(), validator: graphValidator }).strict(),
  z.object({
    status: z.literal("available"),
    revision: sequence.positive(),
    root: member.extend({ seal: z.enum(["stopped", "finalizing"]).nullable() }),
    nested: z.array(nestedWorker).max(MAX_DIRECT_WORKERS * MAX_NESTED_WORKERS),
    children: z.array(member.extend({
      delegationId: DelegationIdSchema,
      worker: z.object({
        id: DelegationIdSchema, role: LocalSubagentAssignmentSchema.shape.role, generation: sequence.positive(),
      }).strict().optional(),
      name: z.string().min(1).max(300),
      modelId: ModelIdSchema,
      reasoningEffort: z.string().min(1).max(48).optional(),
      startedAt: z.string().datetime({ offset: true }).optional(),
      settledAt: z.string().datetime({ offset: true }).optional(),
      resultState: z.enum(["pending", "consuming", "consumed", "cancelled"]).nullable(),
    })).max(graphCapacity),
    next: cursor.nullable(),
    validator: graphValidator.optional(),
    pendingRequests: embeddedRequests.optional(),
  }).strict(),
]);

export type LocalSubagentGraphParams = z.infer<typeof LocalSubagentGraphParamsSchema>;
export type LocalSubagentGraphResult = z.infer<typeof graphResult>;
export const LocalSubagentGraphResultSchema: z.ZodType<
  LocalSubagentGraphResult, z.ZodTypeDef, z.input<typeof graphResult>
> = graphResult;
export type LocalSubagentRequestsParams = z.infer<typeof LocalSubagentRequestsParamsSchema>;
export type LocalSubagentRequestsResult = z.infer<typeof LocalSubagentRequestsResultSchema>;

const transcriptSelector = selector.extend({
  child: selector.omit({ workspaceId: true }).extend({ delegationId: DelegationIdSchema }),
});
export const LocalSubagentLifecycleEventsParamsSchema = transcriptSelector.merge(
  ReplayLifecycleEventsRequestSchema.omit({ turnId: true, backend: true }),
);
export const LocalSubagentLifecycleEventChunkParamsSchema = transcriptSelector.merge(
  ReadLifecycleEventChunkRequestSchema.omit({ turnId: true, backend: true }),
);
export type LocalSubagentLifecycleEventsParams = z.infer<typeof LocalSubagentLifecycleEventsParamsSchema>;
export type LocalSubagentLifecycleEventChunkParams = z.infer<typeof LocalSubagentLifecycleEventChunkParamsSchema>;
