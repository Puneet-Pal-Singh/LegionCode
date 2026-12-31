import {
  WorkerBudgetBalanceSchema, WorkerBudgetSnapshotSchema, type WorkerBudgetBalance,
} from "@repo/platform-protocol";

export function openingBalance(value: unknown) {
  const parsed = WorkerBudgetBalanceSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid opening worker balance");
  const balance = parsed.data;
  if (balance.lifetimeGeneration !== 1 || balance.admitted.workspace || balance.admitted.evidence ||
      !balance.steps || balance.output_tokens < 256) throw new Error("Invalid opening worker grant");
  return balance;
}

export function resumableBalance(value: unknown, generation: number) {
  const parsed = WorkerBudgetSnapshotSchema.safeParse(value);
  if (parsed.success && parsed.data.lifetimeGeneration === generation) return parsed.data;
}

// The claim advances the row generation. The previous balance stays pinned
// until completion so the caller can compare its receipt before spending it.
export function claimedBalance(value: unknown, generation: number) {
  if (generation === 1) return openingBalance(value);
  const previous = resumableBalance(value, generation - 1);
  if (!previous) throw new Error("Invalid worker generation claim");
  return previous;
}

export function completedBalance(value: unknown, generation: number, remaining: WorkerBudgetBalance) {
  const before = claimedBalance(value, generation);
  const parsed = WorkerBudgetBalanceSchema.safeParse(remaining);
  if (!parsed.success) throw new Error("Invalid completed worker balance");
  const after = parsed.data;
  const workspace = after.admitted.workspace - before.admitted.workspace;
  const evidence = after.admitted.evidence - before.admitted.evidence;
  // A tighter owner policy may discard credit. Each descendant admission
  // still spends one lifetime slot, even after a child refunds unused work.
  const followupCost = generation === 1 ? 0 : 1;
  if (after.lifetimeGeneration !== generation || after.followups + followupCost > before.followups ||
      after.steps >= before.steps || after.tools > before.tools || after.output_tokens > before.output_tokens ||
      after.depth > before.depth || after.fanout > before.fanout || workspace < 0 || evidence < 0 ||
      workspace + evidence + after.delegations > before.delegations)
    throw new Error("Invalid worker allowance transition");
  return after;
}
