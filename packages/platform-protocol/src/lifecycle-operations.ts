import { z } from "zod";
import { TurnDiffPayloadSchema, type TurnDiffPayload } from "./artifacts.js";
import { EventSequenceSchema, type EventSequence } from "./common.js";
import { ApprovalDecisionSchema } from "./events.js";
import { ApprovalGrantScopeSchema, LifecycleEventSchema, LifecycleOperationBackendSchema, type LifecycleEvent } from "./lifecycle.js";
import { ApprovalIdSchema, EventIdSchema, TurnIdSchema, UserIdSchema, WorkspaceIdSchema, RunIdSchema, ThreadIdSchema, RunAttemptIdSchema } from "./ids.js";

const MAX_LIFECYCLE_REPLAY_LIMIT = 1_000;

export const LIFECYCLE_EVENT_BYTE_READ_REQUIRED = "lifecycle_event_byte_read_required";
export const LIFECYCLE_EVENT_CHUNK_MAX_BYTES = 256 * 1024;

/** A transport reference to the exact immutable canonical event, never a
 * replacement lifecycle event or an advanceable replay cursor. */
export const LifecycleEventBytesReferenceSchema = z.object({
  formatVersion: z.literal(1),
  turnId: TurnIdSchema,
  eventId: EventIdSchema,
  sequence: EventSequenceSchema,
  byteLength: z.number().int().safe().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type LifecycleEventBytesReference = z.infer<typeof LifecycleEventBytesReferenceSchema>;

export const LifecycleEventBytesRequiredMetadataSchema = z.object({
  reference: LifecycleEventBytesReferenceSchema,
}).strict();
export type LifecycleEventBytesRequiredMetadata = z.infer<typeof LifecycleEventBytesRequiredMetadataSchema>;

export const ReadLifecycleEventChunkRequestSchema = z.object({
  turnId: TurnIdSchema,
  eventId: EventIdSchema,
  sequence: EventSequenceSchema,
  sha256: LifecycleEventBytesReferenceSchema.shape.sha256,
  offset: z.number().int().safe().nonnegative(),
  limit: z.number().int().min(1).max(LIFECYCLE_EVENT_CHUNK_MAX_BYTES).optional(),
  backend: LifecycleOperationBackendSchema.optional(),
}).strict();
export type ReadLifecycleEventChunkRequest = z.infer<typeof ReadLifecycleEventChunkRequestSchema>;

export const ReadLifecycleEventChunkResponseSchema = z.object({
  reference: LifecycleEventBytesReferenceSchema,
  offset: z.number().int().safe().nonnegative(),
  byteLength: z.number().int().min(1).max(LIFECYCLE_EVENT_CHUNK_MAX_BYTES),
  dataBase64: z.string().min(4)
    .max(4 * Math.ceil(LIFECYCLE_EVENT_CHUNK_MAX_BYTES / 3))
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u),
  nextOffset: z.number().int().safe().positive().nullable(),
}).strict().refine((chunk) => {
  const padding = chunk.dataBase64.endsWith("==") ? 2 : chunk.dataBase64.endsWith("=") ? 1 : 0;
  const end = chunk.offset + chunk.byteLength;
  return chunk.dataBase64.length * 3 / 4 - padding === chunk.byteLength &&
    chunk.offset <= chunk.reference.byteLength - chunk.byteLength &&
    chunk.nextOffset === (end < chunk.reference.byteLength ? end : null);
}, "Lifecycle event chunk must preserve its exact byte range and immutable reference");
export type ReadLifecycleEventChunkResponse = z.infer<typeof ReadLifecycleEventChunkResponseSchema>;

const ReceiptSelectionSchema = z.object({
  sessionId: z.string().uuid(),
  threadId: ThreadIdSchema,
  runAttemptId: RunAttemptIdSchema,
}).strict();

const TokenCount = z.number().int().safe().nonnegative();
/** Committed provider measurements may overlap lifecycle usage. Never add them to it. */
export const NativeReceiptSummarySchema = ReceiptSelectionSchema.extend({
  turnId: TurnIdSchema,
  receiptCount: z.number().int().safe().positive(),
  promptTokens: TokenCount,
  completionTokens: TokenCount,
  cachedInputTokens: TokenCount.nullable(),
  cacheWriteTokens: TokenCount.nullable(),
  reasoningTokens: TokenCount.nullable(),
  costUsd: z.number().finite().nonnegative().nullable(),
}).strict();
export type NativeReceiptSummary = z.infer<typeof NativeReceiptSummarySchema>;

export const ReplayLifecycleEventsRequestSchema = z.object({
  turnId: TurnIdSchema,
  afterSequence: EventSequenceSchema.nullable().optional(),
  /** Only settled native turns return receipts. Other authorized turns replay normally. */
  receiptSelection: ReceiptSelectionSchema.extend({
    /** Only an already projected terminal may wait for its original provider requests. */
    terminalEventId: EventIdSchema.optional(),
  }).optional(),
  /** Opt in to bounded runtime failure metadata. Never changes execution. */
  includeDiagnostics: z.literal(true).optional(),
  /** Hold only an empty live tail for a bounded server-side wait. */
  waitForChange: z.literal(true).optional(),
  limit: z.number().int().min(1).max(MAX_LIFECYCLE_REPLAY_LIMIT).optional(),
  backend: LifecycleOperationBackendSchema.optional(),
}).strict();
export type ReplayLifecycleEventsRequest = z.infer<typeof ReplayLifecycleEventsRequestSchema>;

/** Authenticated admission projection, not a terminal event or cleanup receipt. */
export const NativeExecutionRecoveryProjectionSchema = z.object({
  state: z.literal("recovery_required"),
  reason: z.literal("execution_owner_lost"),
  userId: UserIdSchema, workspaceId: WorkspaceIdSchema, sessionId: z.string().min(1).max(200),
  runId: RunIdSchema, threadId: ThreadIdSchema, turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema,
}).strict();
export type NativeExecutionRecoveryProjection = z.infer<typeof NativeExecutionRecoveryProjectionSchema>;

export const RuntimeDiagnosticSchema = z.object({
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  at: z.string().datetime(),
  phase: z.enum(["startup", "runtime", "reconciliation"]),
  cause: z.enum(["owner_missing", "connection_lost", "storage_connection", "storage_value_limit", "storage_conflict", "subrequest_limit",
    "runtime_reset", "timeout", "lifecycle_settlement", "execution_exception"]),
}).strict();
export type RuntimeDiagnostic = z.infer<typeof RuntimeDiagnosticSchema>;

const RunCacheSizeSchema = z.object({
  legacyJsonBytes: z.number().int().nonnegative(),
  fullPages: z.number().int().nonnegative(),
  tailUnits: z.number().int().nonnegative(),
  recordPages: z.number().int().nonnegative().optional(),
  recordStatus: z.enum(["CREATED", "PLANNING", "RUNNING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED"]).optional(),
}).strict();

export const ReplayLifecycleEventsResponseSchema = z.object({
  events: z.array(LifecycleEventSchema),
  nextSequence: EventSequenceSchema.nullable(),
  nativeReceipts: NativeReceiptSummarySchema.optional(),
  nativeReceiptsPending: z.literal(true).optional(),
  nativeReceiptError: z.enum(["read_failed", "limit_exceeded", "invalid_measurement"]).optional(),
  recovery: NativeExecutionRecoveryProjectionSchema.optional(),
  diagnostic: RuntimeDiagnosticSchema.optional(),
  runCache: RunCacheSizeSchema.optional(),
}).strict().refine(page =>
  [page.nativeReceipts, page.nativeReceiptError, page.nativeReceiptsPending].filter(Boolean).length <= 1,
  "A receipt page cannot combine pending, measured and unavailable results");
export interface ReplayLifecycleEventsResponse {
  readonly events: readonly LifecycleEvent[];
  readonly nextSequence: EventSequence | null;
  readonly nativeReceipts?: NativeReceiptSummary;
  readonly nativeReceiptsPending?: true;
  readonly nativeReceiptError?: z.infer<typeof ReplayLifecycleEventsResponseSchema>["nativeReceiptError"];
  readonly recovery?: NativeExecutionRecoveryProjection;
  readonly diagnostic?: RuntimeDiagnostic;
  readonly runCache?: z.infer<typeof RunCacheSizeSchema>;
}

export const FollowLifecycleRequestSchema = ReplayLifecycleEventsRequestSchema.omit({ receiptSelection: true, limit: true, backend: true, waitForChange: true, includeDiagnostics: true })
  .extend({ replayLimit: z.number().int().min(1).max(MAX_LIFECYCLE_REPLAY_LIMIT).optional() })
  .strict();
export type FollowLifecycleRequest = z.infer<typeof FollowLifecycleRequestSchema>;

export const SubmitLifecycleApprovalRequestSchema = z.object({
  turnId: TurnIdSchema,
  approvalId: ApprovalIdSchema,
  decision: ApprovalDecisionSchema,
  grantScope: ApprovalGrantScopeSchema.or(z.literal("once")).optional(),
  decidedBy: UserIdSchema.nullable(),
  reason: z.string().min(1).max(2_000).nullable(),
  backend: LifecycleOperationBackendSchema.optional(),
}).strict();
export type SubmitLifecycleApprovalRequest = z.infer<typeof SubmitLifecycleApprovalRequestSchema>;

export const GetTurnDiffRequestSchema = z.object({ turnId: TurnIdSchema, backend: LifecycleOperationBackendSchema.optional() }).strict();
export type GetTurnDiffRequest = z.infer<typeof GetTurnDiffRequestSchema>;

export const GetTurnDiffResponseSchema = z.object({
  diff: TurnDiffPayloadSchema.nullable(),
}).strict();
export interface GetTurnDiffResponse {
  readonly diff: TurnDiffPayload | null;
}
