import { z } from "zod";
import { ModelIdSchema } from "../ids.js";
import { WorkspaceScopeIdSchema } from "../turn-scope-bootstrap.js";
import { HarnessKindSchema } from "./kind.js";

const reference = z.string().min(1).max(256).refine(value => value.trim() === value);
const prompt = z.string().max(31_000).refine(value => !!value.trim());
export const HarnessTeamTargetSchema = z.object({
  harness: HarnessKindSchema,
  instanceId: reference,
  connectionId: reference,
  modelId: reference.refine(value => ModelIdSchema.safeParse(value).success),
  label: reference,
}).strict();

const replyTo = z.object({ runId: reference, childId: reference }).strict().optional();

export const HarnessTeamCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"), runId: reference, prompt,
    context: z.string().max(31_000).optional(), sourceTurnId: reference.optional(), replyTo,
    lead: HarnessTeamTargetSchema.optional(), reviewers: z.array(HarnessTeamTargetSchema).max(4),
    synthesis: HarnessTeamTargetSchema.optional(),
  }).strict(),
  z.object({ type: z.literal("stop"), runId: reference, childId: reference.optional() }).strict(),
  z.object({ type: z.literal("retry"), runId: reference, childId: reference, commandId: reference }).strict(),
]).superRefine((command, ctx) => {
  if (command.type !== "start") return;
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
export const HarnessTeamChildSchema = z.object({
  id: reference, role: z.enum(["lead", "reviewer", "synthesis"]), target: HarnessTeamTargetSchema,
  state: z.enum(["queued", "running", "completed", "failed", "stopped", "interrupted"]),
  output: z.string().min(1).max(16_000).optional(), error: z.string().max(512).optional(),
}).strict();
export const HarnessTeamRunSchema = z.object({
  id: reference, prompt, createdAt: z.string().datetime(), sourceTurnId: reference.optional(), replyTo,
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
