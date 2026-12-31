import {
  LocalSubagentAssignmentSchema, MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, type LocalSubagentAssignment,
} from "@repo/platform-protocol";
import { z } from "zod";

export type WorkerLimits = NonNullable<LocalSubagentAssignment["budget"]>;
export type WorkerWindow = Readonly<{ steps: number; tools: number; output_tokens: number }>;
export const replyTokens = 256;
export const coordination = { steps: 3, tools: 2, output_tokens: 3 * replyTokens } as const;
export const limitsSchema = LocalSubagentAssignmentSchema.shape.budget;

const nested = z.number().int().min(0).max(MAX_NESTED_WORKERS);
// A checkpoint follows at least one dispatch. Residual tokens may be less
// than the minimum initial grant. Missing restrictions must never default up.
export const WorkerBudgetSnapshotSchema = z.object({
  steps: z.number().int().min(1).max(31),
  tools: z.number().int().min(0).max(48),
  output_tokens: z.number().int().min(1).max(65536),
  delegations: nested,
  depth: z.number().int().min(0).max(1),
  fanout: nested,
  followups: z.number().int().min(0).max(MAX_DIRECT_WORKERS),
  lifetimeGeneration: z.number().int().min(1).max(MAX_DIRECT_WORKERS + 1),
  admitted: z.object({ workspace: nested, evidence: nested }).strict(),
}).strict().refine(value =>
  value.admitted.workspace + value.admitted.evidence + value.delegations <= MAX_NESTED_WORKERS &&
  value.lifetimeGeneration - 1 + value.followups <= MAX_DIRECT_WORKERS &&
  value.fanout <= value.delegations && Boolean(value.depth) === Boolean(value.delegations) &&
  Boolean(value.fanout) === Boolean(value.delegations));
export type WorkerBudgetSnapshot = z.infer<typeof WorkerBudgetSnapshotSchema>;

// Depth stays at one until both hosts can register and replay immediate parents.
export function normalizeWorkerGrant(request?: WorkerLimits, owner?: WorkerLimits): Required<WorkerLimits> {
  const limits = limitsSchema.parse(request);
  const ceiling = limitsSchema.parse(owner);
  const slots = Math.min(limits?.max_delegations ?? 0, ceiling ? ceiling.max_delegations ?? 0 : MAX_NESTED_WORKERS);
  const depth = Math.min(limits?.max_depth ?? 1, ceiling?.max_depth ?? 1, slots, 1);
  const fanout = Math.min(limits?.max_fanout ?? MAX_NESTED_WORKERS, ceiling?.max_fanout ?? MAX_NESTED_WORKERS, slots);
  return {
    max_steps: Math.min(limits?.max_steps ?? 32, ceiling?.max_steps ?? 32),
    max_tools: Math.min(limits?.max_tools ?? 48, ceiling?.max_tools ?? 48),
    max_output_tokens: Math.min(limits?.max_output_tokens ?? 65536, ceiling?.max_output_tokens ?? 65536),
    max_followups: Math.min(limits?.max_followups ?? MAX_DIRECT_WORKERS, ceiling?.max_followups ?? MAX_DIRECT_WORKERS),
    max_delegations: depth && fanout ? slots : 0,
    max_depth: fanout ? depth : 0,
    max_fanout: depth ? fanout : 0,
  };
}

export function validWindow(window: WorkerWindow) {
  return [window.steps, window.tools, window.output_tokens].every(n => Number.isSafeInteger(n) && n >= 0);
}

/** Pure preflight. Host supplies uncommitted capacity after the launch call,
 * excluding existing holds. Include future siblings in slots for incremental
 * admission. Commit the returned batch together under the host's admission lock. */
export function planDirectGrants(window: WorkerWindow, admitted: number, slots: number,
    batch: readonly { owner: WorkerLimits; request?: WorkerLimits }[]): Required<WorkerLimits>[] | undefined {
  if (!validWindow(window) || !Number.isSafeInteger(admitted) || admitted < 0 ||
      !Number.isSafeInteger(slots) || !batch.length || slots < batch.length || admitted + slots > MAX_DIRECT_WORKERS) return;
  const steps = Math.floor((window.steps - coordination.steps) / slots);
  const tools = Math.floor((window.tools - coordination.tools) / slots);
  const output = Math.floor((window.output_tokens - coordination.output_tokens) / slots);
  if (steps < 1 || tools < 0 || output < replyTokens) return;
  return batch.map(({ owner, request }) => {
    const grant = normalizeWorkerGrant(request, limitsSchema.unwrap().parse(owner));
    return { ...grant, max_steps: Math.min(grant.max_steps, steps), max_tools: Math.min(grant.max_tools, tools),
      max_output_tokens: Math.min(grant.max_output_tokens, output) };
  });
}
