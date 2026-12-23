import { z } from "zod";
import { isPrivatePlanPath } from "./PlanInspectionPath.js";

const path = z.string().trim().min(1).max(500).refine(value =>
  !/[\x00-\x1f\x7f`:\\]/.test(value) &&
  value.split("/").every(segment => segment && segment !== "." && segment !== ".." && segment !== "~") &&
  !isPrivatePlanPath(value), "Expected a workspace-relative, non-private path.");

const statement = z.string().trim().min(1).max(1000);

/** Provider-facing output is descriptive. Build owns all tool inputs. */
export const PlanProposalSchema = z.object({
  intent: z.string().trim().min(1).max(2000),
  affectedPaths: z.array(path).max(40),
  evidence: z.array(statement).max(20),
  uncertainties: z.array(statement).max(20),
  steps: z.array(statement).max(20),
  completionConditions: z.array(statement).max(20),
}).strict();

export type PlanProposal = z.infer<typeof PlanProposalSchema>;

const savedProposal = PlanProposalSchema.omit({ intent: true, steps: true }).extend({
  summary: PlanProposalSchema.shape.intent,
  tasks: z.array(z.object({ description: statement })).max(20),
}).strip();

// Older runs stored task lists. Extract only display fields and safe paths.
// Never copy command, content, action, or the previous Build handoff.
const legacyPlan = z.object({
  tasks: z.array(z.object({
    id: z.string().min(1).max(50),
    description: statement,
    dependsOn: z.array(z.string()).max(20).default([]),
    expectedOutput: z.string().optional(),
    input: z.object({ path: z.unknown().optional() }).optional(),
  })).min(1).max(20),
  metadata: z.object({ reasoning: z.string().optional() }).optional(),
  summary: z.string().optional(),
}).refine(value => Boolean(value.metadata || value.summary));

/** Convert legacy storage only. New provider replies must pass the strict schema directly. */
export function readPlanProposal(value: unknown): PlanProposal {
  if (!value || typeof value !== "object" || !("tasks" in value) || "intent" in value) {
    return PlanProposalSchema.parse(value);
  }
  if ("affectedPaths" in value) {
    const { summary, tasks, ...details } = savedProposal.parse(value);
    return { intent: summary, steps: tasks.map(task => task.description), ...details };
  }
  const previous = legacyPlan.parse(value);
  const paths = new Set<string>();
  const conditions = new Set<string>();
  const completed = new Set<string>();
  const pending = [...previous.tasks];
  const steps: string[] = [];
  while (pending.length) {
    const next = pending.findIndex(task => task.dependsOn.every(id => completed.has(id)));
    const task = pending[next];
    if (!task || completed.has(task.id)) throw new Error("Invalid legacy plan dependency.");
    pending.splice(next, 1);
    completed.add(task.id);
    steps.push(task.description);
    const target = path.safeParse(task.input?.path);
    if (target.success) paths.add(target.data);
    const condition = task.expectedOutput?.trim();
    if (condition) conditions.add(condition.slice(0, 1000));
  }
  return PlanProposalSchema.parse({
    intent: (previous.summary?.trim() || previous.metadata?.reasoning?.trim() || steps[0])?.slice(0, 2000),
    affectedPaths: [...paths], steps, evidence: [],
    uncertainties: ["This saved plan predates inspection evidence. Recheck the current workspace."],
    completionConditions: [...conditions],
  });
}
