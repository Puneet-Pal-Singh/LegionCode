import type { LifecycleEvent, ObservedDelegation } from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";
import type { RuntimeLifecycleSettlementIdentity } from "./RuntimeLifecycleSettlement";

export type ReadWorkerResults = () => Promise<readonly {
  workerId: string;
  childTurnId: string;
}[]>;

/** A child turn is a generation, not the lifetime of the worker. Only a
 * fresh start can replace it. Progress cannot reopen a completed generation. */
function openWorkers(history: readonly LifecycleEvent[]) {
  const workers = new Map<string, ObservedDelegation>();
  const generations = new Set<string>();
  for (const event of history) {
    if (event.producer.kind !== "runtime_kernel") throw new Error("Unexpected Native producer");
    if (event.type !== "delegation.observed") continue;
    const child = event.payload;
    const prior = workers.get(child.delegationId);
    if (child.provider !== "native" || (prior && (prior.providerChildId !== child.providerChildId ||
        prior.parentDelegationId !== child.parentDelegationId)))
      throw new Error("Worker ownership changed during replay");
    const key = JSON.stringify([child.delegationId, child.childTurnId]);
    if (prior && child.childTurnId !== prior.childTurnId) {
      if (generations.has(key)) continue;
      if (!child.childTurnStarted || unfinished(prior)) throw new Error("Ambiguous worker generation");
    } else if (prior && (!unfinished(prior) || child.childTurnStarted)) continue;

    generations.add(key);
    // Keep the opening identity. A terminal observation must never repeat
    // preview text, message receipts, actions or inspection evidence.
    if (!prior || child.childTurnStarted || !unfinished(child)) workers.set(child.delegationId, child);
  }
  // Nested children start after their owner. Close them before that owner.
  return [...workers.values()].reverse().filter(unfinished);
}

function unfinished(child: ObservedDelegation) {
  return child.status === "working" || child.status === "unknown";
}

export async function buildHostedWorkerSettlement(
  identity: RuntimeLifecycleSettlementIdentity,
  history: readonly LifecycleEvent[],
  readResults: ReadWorkerResults,
  stopReason: string | undefined,
) {
  const options = { ...identity, producerId: "runtime-kernel-native", clock: { now: () => new Date().toISOString() } };
  // Use the kernel's fenced Native checks for both outcomes, including
  // unresolved hooks, partial receipts, lineage and snapshot disposition.
  const interruption = await RuntimeLifecycleCoordinator.buildFencedNativeInterruption(
    options, history, stopReason ?? "owner lost",
  );
  const workers = openWorkers(history);
  if (stopReason && !workers.length) return interruption;
  const results = await readResults();
  const events: LifecycleEvent[] = [];
  const draft = new RuntimeLifecycleCoordinator({
    ...options,
    sink: { appendBatch: async batch => { events.push(...batch); return batch; } },
  });
  // Restore only the coordinator's canonical state into a collecting sink.
  await draft.restoreHarnessHistory(history);
  for (const worker of workers) {
    const { delegationId, parentDelegationId, provider, providerChildId, childTurnId, title, reportedModel, cloudTask } = worker;
    const completed = results.some(result => result.workerId === delegationId &&
      result.childTurnId === (childTurnId ?? delegationId));
    await draft.recordObservedDelegation({
      delegationId, parentDelegationId, provider, providerChildId, childTurnId, title, reportedModel, cloudTask,
      status: completed ? "completed" : stopReason ? "interrupted" : "failed",
    });
  }
  if (interruption.some(event => event.type === "workspace.snapshot_unavailable"))
    await draft.markWorkspaceSnapshotUnavailable("worker_not_quiescent");
  if (stopReason) await draft.interrupt(stopReason);
  else await draft.fail({
    code: "worker_unavailable", message: "The hosted worker owner was lost.",
    retryable: false, correlationId: null, details: null,
  });
  return events;
}
