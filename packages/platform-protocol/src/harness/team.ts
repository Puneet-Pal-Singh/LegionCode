import { z } from "zod";
import { ModelIdSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema } from "../ids.js";
import { WorkspaceScopeIdSchema } from "../turn-scope-bootstrap.js";
import { HarnessKindSchema } from "./kind.js";
import { ContentDigestSchema } from "../task-workspaces.js";

const reference = z.string().min(1).max(256).refine(value => value.trim() === value);
const prompt = z.string().max(31_000).refine(value => !!value.trim());
export const HarnessReviewFocusSchema = z.enum(["architecture", "correctness", "security", "performance", "usability"]);
export const HarnessTeamTargetSchema = z.object({
  harness: HarnessKindSchema,
  instanceId: reference,
  connectionId: reference,
  // Historical receipts predate revision binding. Admission requires it for new work.
  accountRevision: ContentDigestSchema.optional(),
  modelId: reference.refine(value => ModelIdSchema.safeParse(value).success),
  label: reference,
  publicFree: z.literal(true).optional(),
  focus: HarnessReviewFocusSchema.optional(),
}).strict().refine(target => !target.publicFree || target.harness === "opencode",
  "Public free reviews require OpenCode");

const sourceAttempt = z.object({
  threadId: ThreadIdSchema,
  runAttemptId: RunAttemptIdSchema,
}).strict();

const replyTo = z.object({ runId: reference, childId: reference }).strict().optional();

// Two instances can reference the same payer. Labels and focus do not
// authorize a second review on that account and model.
export function hasDuplicateReviewers(reviewers: readonly HarnessTeamTarget[]) {
  const routes = reviewers.map(({ connectionId, modelId }) =>
    JSON.stringify([connectionId, modelId]));
  return new Set(routes).size !== routes.length;
}

export const HarnessTeamCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"), runId: reference, prompt,
    context: z.string().max(31_000).optional(), sourceTurnId: reference.optional(), replyTo,
    sourceAttempt: sourceAttempt.optional(),
    lead: HarnessTeamTargetSchema.optional(), reviewers: z.array(HarnessTeamTargetSchema).max(4),
    synthesis: HarnessTeamTargetSchema.optional(),
  }).strict(),
  z.object({ type: z.literal("stop"), runId: reference, childId: reference.optional() }).strict(),
  z.object({ type: z.literal("retry"), runId: reference, childId: reference, commandId: reference }).strict(),
]).superRefine((command, ctx) => {
  if (command.type !== "start") return;
  if (hasDuplicateReviewers(command.reviewers))
    ctx.addIssue({ code: "custom", path: ["reviewers"], message: "Choose each reviewer account and model once" });
  if (command.lead?.focus || command.synthesis?.focus)
    ctx.addIssue({ code: "custom", message: "Only reviewers can have a review focus" });
  if (command.sourceTurnId || command.sourceAttempt) {
    if (!command.sourceAttempt || !TurnIdSchema.safeParse(command.sourceTurnId).success ||
        command.lead || command.replyTo || !command.reviewers.length) {
      ctx.addIssue({ code: "custom", message: "Select a saved chat attempt and at least one reviewer" });
    }
    if ((command.context?.length ?? 0) > 24_000 || containsTeamCredential(command.prompt, command.context ?? "")) {
      ctx.addIssue({ code: "custom", message: "Review history exceeds the limit or may contain credentials" });
    }
  }
  if (command.replyTo && (!command.lead || !command.context || command.sourceTurnId || command.reviewers.length))
    ctx.addIssue({ code: "custom", message: "A follow-up needs one recipient and one saved reply" });
  if (command.synthesis && !command.reviewers.length)
    ctx.addIssue({ code: "custom", message: "Synthesis requires at least one reviewer" });
  else if (!command.lead && !command.reviewers.length)
    ctx.addIssue({ code: "custom", message: "Select a lead or reviewer" });
  // Reserve space for instructions and the entire lead proposal inside the draft limit.
  const limit = command.lead && command.reviewers.length ? 15_000 : 31_000;
  if (command.prompt.length + (command.context?.length ?? 0) > limit)
    ctx.addIssue({ code: "custom", message: `Prompt and context exceed ${limit} characters` });
});

export const HarnessTeamScopeSchema = z.object({
  workspaceId: WorkspaceScopeIdSchema, environmentId: reference, sessionId: reference,
}).strict();
export const HarnessTeamRequestSchema = HarnessTeamScopeSchema.extend({ command: HarnessTeamCommandSchema });
// Opt in on reads only. Older clients validate a strict response and should
// continue to receive the original shape, including for new prompt jobs.
export const HarnessTeamReadSchema = HarnessTeamScopeSchema.extend({
  includeExecution: z.literal(true).optional(),
});
// Never forward the provider response or raw accounting metadata to clients.
export const HarnessLeadUsageSchema = z.object({
  measurementSource: z.enum(["provider", "estimate"]),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().finite().nonnegative().optional(),
}).strict();
export const HarnessReviewExecutionSchema = z.object({
  placement: z.literal("hosted"),
  capability: z.literal("saved_change_text_review"),
  generation: z.number().int().min(0).max(64),
  delivery: z.enum(["pending", "delivered", "suppressed", "expired"]),
  leadSynthesis: z.enum(["waiting", "dispatched", "completed", "unknown", "cancelled"]).optional(),
  leadUsage: HarnessLeadUsageSchema.optional(),
  tasks: z.array(z.object({
    childId: reference,
    state: z.enum(["accepted", "preparing", "running", "blocked", "cancelled", "failed", "unknown", "completed"]),
  }).strict()).min(1).max(5),
}).strict();
export type HarnessReviewExecution = z.infer<typeof HarnessReviewExecutionSchema>;
export type HarnessTeamRead = z.infer<typeof HarnessTeamReadSchema>;
export const HarnessTeamChildSchema = z.object({
  id: reference, role: z.enum(["lead", "reviewer", "synthesis"]), target: HarnessTeamTargetSchema,
  state: z.enum(["queued", "running", "completed", "failed", "stopped", "interrupted"]),
  output: z.string().min(1).max(16_000).optional(), error: z.string().max(512).optional(),
}).strict();
export const HarnessTeamRunSchema = z.object({
  execution: HarnessReviewExecutionSchema.optional(),
  id: reference, prompt, createdAt: z.string().datetime(), sourceTurnId: reference.optional(), replyTo,
  sourceStatus: z.enum(["waiting", "ready", "unavailable"]).optional(),
  sourceAttempt: sourceAttempt.optional(),
  retryReceipts: z.array(z.object({ commandId: reference, childId: reference }).strict()).max(64).optional(),
  children: z.array(HarnessTeamChildSchema).min(1).max(6),
}).strict();
export const MAX_HARNESS_TEAM_RUNS = 12;
export const HarnessTeamResponseSchema = z.object({
  runs: z.array(HarnessTeamRunSchema).max(MAX_HARNESS_TEAM_RUNS),
}).strict();

export type HarnessTeamScope = z.infer<typeof HarnessTeamScopeSchema>;
export type HarnessTeamRequest = z.infer<typeof HarnessTeamRequestSchema>;
export type HarnessTeamResponse = z.infer<typeof HarnessTeamResponseSchema>;
export type HarnessTeamTarget = z.infer<typeof HarnessTeamTargetSchema>;
export type HarnessTeamCommand = z.infer<typeof HarnessTeamCommandSchema>;
export type HarnessTeamChild = z.infer<typeof HarnessTeamChildSchema>;
export type HarnessTeamRun = z.infer<typeof HarnessTeamRunSchema>;

const credential = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[a-z\d_-]{16,}|(?:authorization|api[-_]?key|password|secret|token)\s*[:=]\s*["']?[^\s"']{8,}/iu;

export function containsTeamCredential(...values: string[]) {
  return values.some(value => credential.test(value));
}

export function canSynthesizeTeam(run: HarnessTeamRun) {
  return run.children.some(child => child.role === "reviewer") &&
    run.children.every(child => child.role === "synthesis" || (child.state === "completed" && !!child.output?.trim()));
}

// A cursor identifies a position in one ordered, scoped view. Only detail
// reads carry the full receipts needed for replies and command recovery.
export const MAX_TEAM_PAGE_SIZE = 6;
const teamCursor = z.object({
  revision: ContentDigestSchema,
  offset: z.number().int().positive().lt(MAX_HARNESS_TEAM_RUNS),
}).strict();
export const HarnessTeamSnapshotRequestSchema = HarnessTeamScopeSchema.extend({
  view: z.literal("snapshot"),
  limit: z.number().int().positive().max(MAX_TEAM_PAGE_SIZE).optional(),
  cursor: teamCursor.optional(),
});
export const HarnessTeamDetailRequestSchema = HarnessTeamScopeSchema.extend({
  view: z.literal("detail"),
  runIds: z.array(reference).min(1).max(MAX_TEAM_PAGE_SIZE)
    .refine(ids => new Set(ids).size === ids.length),
});
const teamSummary = HarnessTeamRunSchema.pick({
  id: true, createdAt: true, sourceStatus: true, execution: true,
}).extend({
  revision: ContentDigestSchema,
  children: z.array(HarnessTeamChildSchema.pick({ id: true, role: true, state: true })).min(1).max(6),
});
export const HarnessTeamSnapshotSchema = HarnessTeamScopeSchema.extend({
  view: z.literal("snapshot"),
  revision: ContentDigestSchema,
  reset: z.boolean(),
  nextCursor: teamCursor.optional(),
  runs: z.array(teamSummary).max(MAX_TEAM_PAGE_SIZE),
});
export const HarnessTeamDetailSchema = HarnessTeamScopeSchema.extend({
  view: z.literal("detail"),
  runs: z.array(z.object({ revision: ContentDigestSchema, run: HarnessTeamRunSchema }).strict())
    .min(1).max(MAX_TEAM_PAGE_SIZE),
});
export type HarnessTeamSnapshotRequest = z.infer<typeof HarnessTeamSnapshotRequestSchema>;
export type HarnessTeamDetailRequest = z.infer<typeof HarnessTeamDetailRequestSchema>;
export type HarnessTeamSnapshot = z.infer<typeof HarnessTeamSnapshotSchema>;
export type HarnessTeamDetail = z.infer<typeof HarnessTeamDetailSchema>;
