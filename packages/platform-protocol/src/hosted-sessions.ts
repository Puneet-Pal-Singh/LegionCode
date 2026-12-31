import { ActivityContextSchema } from "./conversation.js";
import { z } from "zod";
import { RunIdSchema, ThreadIdSchema, RunAttemptIdSchema } from "./ids.js";
import { TurnIdSchema } from "./ids.js";
import { CloudDestinationSchema, HostedWorkspaceRepositorySchema } from "./hosted-workspaces.js";

// Hosted records use persisted session UUIDs, independent of local Thread IDs.
export const HostedSessionParamsSchema = z.object({ sessionId: z.string().uuid() }).strict();

// This reserved namespace can only narrow a turn to an answer without tools.
// A local sender uses the recipient's ID and must match its local dispatch.
export function cloudReportSender(clientMessageId: string): string | null {
  if (!clientMessageId.startsWith("agent-report-")) return null;
  const match = /^agent-report-(.{36})-[a-f0-9]{12}$/u.exec(clientMessageId);
  return HostedSessionParamsSchema.shape.sessionId.parse(match?.[1]);
}

export const HostedSessionWorkspaceContextRequestSchema = HostedSessionParamsSchema.extend({
  runId: RunIdSchema.optional(),
}).strict();
export const HostedSessionWorkspaceContextSchema = z.object({
  sessionId: z.string().uuid(),
  workspaceId: z.string().min(1).nullable(),
  threadId: z.string().min(1).nullable(),
  workspaceStatus: z.enum(["active", "archived"]).nullable(),
  repository: HostedWorkspaceRepositorySchema.nullable(),
  selectedBranch: z.string().min(1).nullable(),
  runBranch: z.string().min(1).nullable(),
}).strict();
export const HostedSessionPullRequestSchema = z.object({
  publishedTurnId: TurnIdSchema.optional(),
  number: z.number().int().positive().safe(),
  title: z.string().min(1),
  url: z.string().url(),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
}).strict();
export const HostedSessionPullRequestsResponseSchema = z.discriminatedUnion("status", [
  z.object({
    sessionId: z.string().uuid(),
    status: z.literal("available"),
    pullRequests: z.array(HostedSessionPullRequestSchema),
  }).strict(),
  z.object({
    sessionId: z.string().uuid(),
    status: z.literal("unavailable"),
  }).strict(),
]);
export const HostedSessionReadReceiptRequestSchema = HostedSessionParamsSchema.extend({ terminalTurnId: TurnIdSchema }).strict();
export const HostedSessionReadReceiptSchema = z.object({
  sessionId: z.string().uuid(),
  lastAcknowledgedTerminalTurnId: TurnIdSchema,
  acknowledgedAt: z.string().datetime(),
}).strict();
export const HostedSessionActivityReviewRequestSchema = HostedSessionReadReceiptRequestSchema.extend({
  settled: z.boolean(),
}).strict();
export const HostedSessionActivityReviewSchema = z.object({
  turnId: TurnIdSchema,
  settledAt: z.string().datetime(),
}).strict();
export const HostedSessionActivityReviewResponseSchema = HostedSessionParamsSchema.extend({
  activityReview: HostedSessionActivityReviewSchema.nullable(),
}).strict();
const HostedSessionTerminalTurnSchema = z.object({
  turnId: TurnIdSchema,
  finishedAt: z.string().datetime(),
  outcome: z.enum(["completed", "failed", "stopped"]),
}).strict();
// A dispatch is a separate source action. Its turn and attempt are never
// usable as authority to read or interrupt the hosted child's runtime.
// The initial run is persisted on the dispatch even if admission needs recovery.
// This reserved namespace only narrows permissions. Follow-ups have fresh IDs.
const explorePrefix = "run_explore_";
export function createCloudWorkerRunId(role?: "explore", reviewed = false) {
  const prefix = role === "explore" ? explorePrefix : "run_";
  return RunIdSchema.parse(prefix + (reviewed ? "review_" : "") + crypto.randomUUID().replaceAll("-", ""));
}

// This marker restricts event visibility only. It grants no execution rights.
export function isReviewedCloudRun(runId: string) {
  return /^run_(?:explore_)?review_[a-f0-9]{32}$/u.test(runId);
}

export function isCloudExploreRun(runId: string) {
  return runId.startsWith(explorePrefix);
}

export const CloudDispatchSchema = z.object({
  owner: z.string().min(1).max(128),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("local"), id: ThreadIdSchema }).strict(),
    z.object({ kind: z.literal("hosted"), id: z.string().uuid() }).strict(),
  ]),
  proposalId: z.string().min(1).max(160).optional(),
  turnId: TurnIdSchema,
  attemptId: RunAttemptIdSchema,
  requestId: z.string().uuid(),
  runId: RunIdSchema,
  destination: CloudDestinationSchema,
  permission: z.literal("ask_always"),
  worker: z.number().int().min(1).max(4),
  reportToParent: z.literal(true).optional(),
  // A partial reservation preserves every original slot without copying prompts.
  review: z.array(z.union([
    z.object({ route: z.enum(["skip", "local"]) }).strict(),
    z.object({
      route: z.enum(["explore", "build"]), sessionId: z.string().uuid(), requestId: z.string().uuid(),
      environmentId: z.string().uuid().nullable().optional(), snapshotId: z.string().uuid().nullable().optional(),
    }).strict(),
  ])).min(1).max(4).optional(),
}).strict().superRefine(({ review, reportToParent, source, proposalId, worker, runId, requestId, destination }, context) => {
  if (!review) {
    if (worker > 2 || reportToParent) context.addIssue({ code: z.ZodIssueCode.custom, message: "Missing Cloud review" });
    return;
  }
  const slot = review[worker - 1];
  const remote = review.flatMap(row => "sessionId" in row ? [row] : []);
  if (!proposalId?.trim() || !destination.authority || !slot || !("requestId" in slot) ||
      ((slot.environmentId !== undefined || slot.snapshotId !== undefined) &&
        (slot.environmentId !== destination.environmentId || slot.snapshotId !== destination.snapshotId)) ||
      slot.requestId !== requestId || (slot.route === "explore") !== isCloudExploreRun(runId) ||
      (source.kind !== "local" && review.some(row => row.route === "local")) ||
      new Set(remote.map(row => row.sessionId)).size !== remote.length ||
      new Set(remote.map(row => row.requestId)).size !== remote.length)
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid Cloud review binding" });
});

export const HostedSessionCreateRequestSchema = z.object({
  dispatch: CloudDispatchSchema.optional(),
  destination: CloudDestinationSchema.optional(),
  sessionId: z.string().uuid(),
  runId: RunIdSchema.optional(),
  workspaceId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(160).optional(),
  repository: z.string().trim().min(1).max(240).nullable().optional(),
  mode: z.string().trim().min(1).max(64).optional(),
}).strict();
export const HostedSessionRenameRequestSchema = HostedSessionParamsSchema.extend({
  title: z.string().trim().min(1).max(80),
}).strict();

export const HostedSessionSchema = z.object({
  dispatch: CloudDispatchSchema.optional(),
  id: z.string().uuid(),
  userId: z.string().min(1),
  workspaceId: z.string().min(1).nullable(),
  threadId: z.string().min(1).nullable(),
  taskId: z.string().min(1),
  title: z.string(),
  titleSource: z.enum(["preview", "generated", "user"]),
  titleVersion: z.number().int().positive().optional(),
  repository: z.string().nullable(),
  activeRunId: z.string().min(1).nullable(),
  latestRunId: z.string().min(1).nullable().optional(),
  mode: z.string(),
  status: z.enum(["idle", "running", "completed", "paused", "failed", "waiting_for_approval"]),
  pinnedAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  titleStatus: z.enum(["pending", "ready", "failed"]).optional(),
  lastTerminalTurnId: TurnIdSchema.nullable().optional(),
  lastTerminalTurn: HostedSessionTerminalTurnSchema.nullable().optional(),
  activityContext: ActivityContextSchema.optional(),
  waitingForInputTurnId: TurnIdSchema.nullable().optional(),
  activityReview: HostedSessionActivityReviewSchema.nullable().optional(),
  lastAcknowledgedTerminalTurnId: TurnIdSchema.nullable().optional(),
}).strict();
export const HostedTaskSchema = z.object({
  id: z.string().min(1), userId: z.string().min(1), workspaceId: z.string().nullable(),
  title: z.string(), status: z.enum(["active", "archived"]),
  createdAt: z.string(), updatedAt: z.string(), archivedAt: z.string().nullable(),
}).strict();
export const HostedSessionsResponseSchema = z.object({
  tasks: z.array(HostedTaskSchema), sessions: z.array(HostedSessionSchema),
}).strict();
export const HostedArchivedSessionsResponseSchema = z.object({ sessions: z.array(HostedSessionSchema) }).strict();
export const HostedSessionResponseSchema = z.object({ session: HostedSessionSchema }).strict();

export type HostedSession = z.infer<typeof HostedSessionSchema>;
export type HostedSessionWorkspaceContext = z.infer<typeof HostedSessionWorkspaceContextSchema>;
export type HostedSessionWorkspaceContextRequest = z.infer<typeof HostedSessionWorkspaceContextRequestSchema>;
export type HostedSessionPullRequest = z.infer<typeof HostedSessionPullRequestSchema>;
export type HostedSessionPullRequestsResponse = z.infer<typeof HostedSessionPullRequestsResponseSchema>;
export type HostedSessionActivityReviewRequest = z.infer<typeof HostedSessionActivityReviewRequestSchema>;
export type HostedSessionActivityReviewResponse = z.infer<typeof HostedSessionActivityReviewResponseSchema>;
export type HostedSessionReadReceipt = z.infer<typeof HostedSessionReadReceiptSchema>;
export type HostedSessionCreateRequest = z.input<typeof HostedSessionCreateRequestSchema>;
export type HostedSessionRenameRequest = z.infer<typeof HostedSessionRenameRequestSchema>;
export type HostedSessionsResponse = z.infer<typeof HostedSessionsResponseSchema>;
