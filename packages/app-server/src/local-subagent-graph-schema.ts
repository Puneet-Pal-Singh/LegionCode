import {
  ApprovalIdSchema, DelegationIdSchema, EventIdSchema, ItemIdSchema, RunAttemptIdSchema,
  RunIdSchema, ThreadIdSchema, TurnIdSchema, WorkspaceIdSchema,
  ReadLifecycleEventChunkRequestSchema, ReplayLifecycleEventsRequestSchema,
} from "@repo/platform-protocol";
import { z } from "zod";

export const LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES = 32 * 1024;
export const LOCAL_SUBAGENT_REQUESTS_MAX_RESPONSE_BYTES = 48 * 1024;
const graphCapacity = 24;
const requestCapacity = 32;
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
});
export const LocalSubagentRequestsParamsSchema = selector.extend({
  limit: z.number().int().min(1).max(requestCapacity),
  after: requestCursor.nullable(),
});

const member = z.object({
  scope: selector,
  sequence,
  latestEventId: EventIdSchema.nullable(),
  executionEvidence: z.enum(["bound", "started", "attempt_terminal", "completed", "failed", "interrupted"]),
}).strict();
const stale = z.object({ status: z.literal("stale") }).strict();
const unavailable = z.object({ status: z.literal("unavailable") }).strict();
export const LocalSubagentGraphResultSchema = z.discriminatedUnion("status", [
  stale, unavailable,
  z.object({ status: z.literal("unchanged"), revision: sequence.positive(), validator: graphValidator }).strict(),
  z.object({
    status: z.literal("available"),
    revision: sequence.positive(),
    root: member.extend({ seal: z.enum(["stopped", "finalizing"]).nullable() }),
    children: z.array(member.extend({
      delegationId: DelegationIdSchema,
      resultState: z.enum(["pending", "consuming", "consumed", "cancelled"]).nullable(),
    })).max(graphCapacity),
    next: cursor.nullable(),
    validator: graphValidator.optional(),
  }).strict(),
]);

const requestRef = z.object({ turnId: TurnIdSchema, itemId: ItemIdSchema, eventId: EventIdSchema, sequence: sequence.positive() }).strict();
export const LocalSubagentRequestsResultSchema = z.discriminatedUnion("status", [
  stale, unavailable,
  z.object({
    status: z.literal("available"),
    revision: sequence.positive(),
    coverage: z.object({ rootAfterSequence: sequence, childrenAfterSequence: z.literal(0) }).strict(),
    requests: z.array(z.discriminatedUnion("kind", [
      requestRef.extend({ kind: z.literal("approval"), requestId: ApprovalIdSchema }),
      requestRef.extend({ kind: z.literal("user_input"), requestId: z.string().min(1).max(160) }),
    ])).max(requestCapacity),
    next: requestCursor.nullable(),
  }).strict(),
]);

export type LocalSubagentGraphParams = z.infer<typeof LocalSubagentGraphParamsSchema>;
export type LocalSubagentGraphResult = z.infer<typeof LocalSubagentGraphResultSchema>;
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
