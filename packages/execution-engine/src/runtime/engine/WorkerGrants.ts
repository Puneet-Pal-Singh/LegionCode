import {
  LocalSubagentAssignmentSchema, MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS, type LocalSubagentAssignment,
} from "@repo/platform-protocol";
export {
  WorkerBudgetBalanceSchema, WorkerBudgetSnapshotSchema, type WorkerBudgetBalance, type WorkerBudgetSnapshot,
} from "@repo/platform-protocol";

export type WorkerLimits = NonNullable<LocalSubagentAssignment["budget"]>;
export type WorkerWindow = Readonly<{ steps: number; tools: number; output_tokens: number }>;
export type TransferAction = (admit: () => boolean) => boolean;

// The tracker reads live holds during synchronous admission. Only release
// the matching credit if it records the call, before any approval can yield.
export function transferHeldTools(charge: { tools: number }, count: number, admit: () => boolean) {
  if (!Number.isSafeInteger(count) || count <= 0 || count > charge.tools) return false;
  charge.tools -= count;
  let admitted = false;
  try {
    admitted = admit();
    return admitted;
  } finally {
    if (!admitted) charge.tools += count;
  }
}

export type BudgetReason =
  | "checkout_unavailable" | "invalid_owner" | "scope" | "unsupported" | "scheduler_full"
  | "stopped" | "closed" | "busy" | "invalid_window" | "invalid_grant" | "direct_limit"
  | "steps" | "tools" | "output_tokens" | "delegations" | "depth" | "fanout"
  | "followup_required" | "followups" | "attempt_followups" | "incomplete" | "uncollected" | "stale_generation";
export type BudgetDecision<T> = { ok: true; value: T } | { ok: false; reason: BudgetReason };

export function denied(reason: BudgetReason) {
  return { ok: false, reason } as const;
}

export const replyTokens = 256;
export const coordination = { steps: 3, tools: 2, output_tokens: 3 * replyTokens } as const;
export const limitsSchema = LocalSubagentAssignmentSchema.shape.budget;

// The legacy single-argument path stays at one hop. A deeper branch needs
// explicit depth and lifetime slots from both the assignment and its owner.
export function normalizeWorkerGrant(request?: WorkerLimits, owner?: WorkerLimits): Required<WorkerLimits> {
  const limits = limitsSchema.parse(request);
  const ceiling = limitsSchema.parse(owner);
  const slots = Math.min(limits?.max_delegations ?? 0, ceiling ? ceiling.max_delegations ?? 0 : MAX_NESTED_WORKERS);
  const depth = Math.min(limits?.max_depth ?? 1, ceiling?.max_depth ?? 1, slots);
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
  const result = decideDirectGrants(window, admitted, slots, batch);
  return result.ok ? result.value : undefined;
}

export function decideDirectGrants(window: WorkerWindow, admitted: number, slots: number,
    batch: readonly { owner: WorkerLimits; request?: WorkerLimits }[]): BudgetDecision<Required<WorkerLimits>[]> {
  if (!validWindow(window)) return denied("invalid_window");
  if (!Number.isSafeInteger(admitted) || admitted < 0 || !Number.isSafeInteger(slots) ||
      !batch.length || slots < batch.length || admitted + slots > MAX_DIRECT_WORKERS) return denied("direct_limit");
  const steps = Math.floor((window.steps - coordination.steps) / slots);
  const tools = Math.floor((window.tools - coordination.tools) / slots);
  const output = Math.floor((window.output_tokens - coordination.output_tokens) / slots);
  if (steps < 1) return denied("steps");
  if (tools < 0) return denied("tools");
  if (output < replyTokens) return denied("output_tokens");
  const grants = [];
  for (const { owner, request } of batch) {
    if (!limitsSchema.unwrap().safeParse(owner).success || !limitsSchema.safeParse(request).success)
      return denied("invalid_grant");
    const grant = normalizeWorkerGrant(request, owner);
    grants.push({ ...grant, max_steps: Math.min(grant.max_steps, steps), max_tools: Math.min(grant.max_tools, tools),
      max_output_tokens: Math.min(grant.max_output_tokens, output) });
  }
  return { ok: true, value: grants };
}

// Each lease debits the live balance immediately. The difference from the
// start includes running descendants. Subtract it once from the turn window.
export function workerWindow(start: WorkerWindow, allocation: WorkerWindow, remaining: WorkerWindow,
    canInspect: (count: number) => boolean, live?: WorkerWindow): WorkerWindow {
  if (!validWindow(allocation) || (live && !validWindow(live)))
    return { steps: 0, tools: 0, output_tokens: 0 };
  const free = (key: keyof WorkerWindow) => Math.max(0, Math.min(
    remaining[key], allocation[key] - (start[key] - remaining[key]), live?.[key] ?? remaining[key],
  ));
  let tools = free("tools");
  let lower = 0;
  while (lower < tools) {
    const count = Math.ceil((tools + lower) / 2);
    if (canInspect(count)) lower = count;
    else tools = count - 1;
  }
  return { steps: free("steps"), tools, output_tokens: free("output_tokens") };
}
