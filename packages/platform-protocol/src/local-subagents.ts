import { z } from "zod";
import { ReasoningEffortSchema } from "./capabilities.js";
import { DelegationIdSchema, ModelIdSchema } from "./ids.js";

export const MAX_DIRECT_WORKERS = 4;
export const MAX_NESTED_WORKERS = 2;

export const LOCAL_SUBAGENT_ROLES = {
  worker: { name: "Worker", description: "Implement exact edits in assigned files" },
  explore: { name: "Explorer", description: "Trace code and find evidence" },
  review: { name: "Reviewer", description: "Find bugs and edge cases" },
  plan: { name: "Planner", description: "Compare options and outline steps" },
} as const;

export type LocalSubagentRole = keyof typeof LOCAL_SUBAGENT_ROLES;

const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|cpp|h|swift|kt|rb|php|css|scss|vue|svelte|html|md|sql|toml|json)$/iu;
const PRIVATE = /(?:^|\/)(?:\.|node_modules\/)|(?:secret|credential|private[-_]?key|password|token[s]?\.)/iu;

export function isSubagentSource(path: string) {
  return /^[\w./-]+$/u.test(path) && SOURCE.test(path) && !PRIVATE.test(path) &&
    !path.startsWith("/") && !path.includes("//");
}

// Lifetime limits include continuations and any work delegated by this worker.
export const WorkerBudgetSchema = z.object({
  max_steps: z.number().int().min(1).max(32).optional(),
  max_tools: z.number().int().min(0).max(48).optional(),
  max_output_tokens: z.number().int().min(256).max(65536).optional(),
  max_delegations: z.number().int().min(0).max(MAX_NESTED_WORKERS).optional(),
  // Remaining workspace hops and concurrent children are ceilings, never grants.
  max_depth: z.number().int().min(0).max(2).optional(),
  max_fanout: z.number().int().min(0).max(MAX_NESTED_WORKERS).optional(),
  max_followups: z.number().int().min(0).max(MAX_DIRECT_WORKERS).optional(),
}).strict();

const nested = z.number().int().min(0).max(MAX_NESTED_WORKERS);
// Durable balances include newly created and exhausted rows. Lifecycle,
// delivery and ownership checks remain separate from these numeric limits.
export const WorkerBudgetBalanceSchema = z.object({
  steps: z.number().int().min(0).max(32),
  tools: z.number().int().min(0).max(48),
  output_tokens: z.number().int().min(0).max(65536),
  delegations: nested,
  depth: nested,
  fanout: nested,
  followups: z.number().int().min(0).max(MAX_DIRECT_WORKERS),
  lifetimeGeneration: z.number().int().min(1).max(MAX_DIRECT_WORKERS + 1),
  admitted: z.object({ workspace: nested, evidence: nested }).strict(),
}).strict().refine(value =>
  value.admitted.workspace + value.admitted.evidence + value.delegations <= MAX_NESTED_WORKERS &&
  value.lifetimeGeneration - 1 + value.followups <= MAX_DIRECT_WORKERS &&
  value.depth <= value.delegations && value.fanout <= value.delegations && Boolean(value.depth) === Boolean(value.delegations) &&
  Boolean(value.fanout) === Boolean(value.delegations));
export type WorkerBudgetBalance = z.infer<typeof WorkerBudgetBalanceSchema>;

// Each completed generation consumed at least one step. Even a sub-256
// token residual can support a final answer without tools.
export const WorkerBudgetSnapshotSchema = WorkerBudgetBalanceSchema.refine(value =>
  value.steps > 0 && value.steps + value.lifetimeGeneration <= 32 &&
  value.output_tokens > 0 && value.followups > 0);
export type WorkerBudgetSnapshot = z.infer<typeof WorkerBudgetSnapshotSchema>;

export const WorkerShellCommandSchema = z.object({
  command: z.string().min(1).max(500).regex(/^[^\p{Cc}\p{Cf}]+$/u).refine(value => value.trim().length > 0),
}).strict();

const assignment = z.object({
  context: z.enum(["fresh", "history"]).optional(),
  model: ModelIdSchema.optional(),
  reasoning_effort: ReasoningEffortSchema.optional(),
  budget: WorkerBudgetSchema.optional(),
  role: z.enum(["explore", "review", "plan", "worker"]),
  // Hosted verification is limited to the script chosen by the parent.
  verification: z.enum(["npm run build", "npm run lint", "npm run check-types", "npm run typecheck",
    "pnpm run build", "pnpm run lint", "pnpm run check-types", "pnpm run typecheck"]).optional(),
  owned_paths: z.array(z.string().max(500).refine(isSubagentSource)).min(1).max(4).optional(),
  title: z.string().trim().min(1).max(64).regex(/^[^\r\n]+$/u),
  task: z.string().trim().min(1).max(2000),
}).strict();

// Checkpoint replay and host-issued continuations retain the original title.
// Only new assignments choose a name in the messaging address space.
const admissionTitle = assignment.shape.title.refine(value => {
  const key = value.normalize("NFKC").trim().toLowerCase();
  return key !== "parent" && !DelegationIdSchema.safeParse(key).success;
}, "Worker names cannot be parent or a delegation ID.");

export const LocalSubagentAssignmentSchema = Object.assign(assignment, {
  forAdmission: assignment.extend({ title: admissionTitle }),
});

export type LocalSubagentAssignment = z.infer<typeof LocalSubagentAssignmentSchema>;
