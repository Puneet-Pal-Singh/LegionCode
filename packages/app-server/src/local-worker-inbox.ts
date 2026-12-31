import { WorkerQueueFull } from "@legioncode/execution-engine/runtime/engine/WorkerQuestions";
import type { LocalChildChannel } from "@legioncode/execution-engine/runtime/engine/KernelAgenticProvider";
import type { LocalPersistence } from "@repo/event-store/local";
import type { ObservedDelegation, ToolCallId } from "@repo/platform-protocol";

type Id = ObservedDelegation["delegationId"];
type Store = ReturnType<LocalPersistence["childResults"]["workerInbox"]>;

export function localInbox(store: Store, current: () => void, notify: LocalChildChannel["inbox"]["applied"]) {
  // A live count wakes the provider. Only SQLite holds pending bodies and
  // selects which entries cross the dispatch fence.
  let pending = 0;
  let dispatched = 0;
  let stopped = false;
  const enqueue = (...args: Parameters<Store["enqueue"]>) => {
    if (stopped) return false;
    current();
    const [entry, sibling] = args;
    let result;
    try {
      result = store.enqueue(entry, sibling);
    } catch (error) {
      if (entry.kind === "report" || entry.existingOnly || stopped) throw error;
      current();
      result = store.enqueue({ ...entry, existingOnly: true }, sibling);
      if (result !== "duplicate") throw error;
    }
    if (result === "full") throw new WorkerQueueFull();
    // The original writer can commit and lose its response before pending
    // increments. Read the authorized snapshot without dispatching again.
    if (result === "duplicate") pending = dispatched + store.snapshot().entries.length;
    if (result === "queued") pending++;
    return result !== "rejected";
  };
  return {
    get length() { return pending; },
    parent(id: ToolCallId, text: string, reconcile = false) {
      return enqueue({ kind: "parent", id, text, existingOnly: reconcile ? true : undefined });
    },
    receive(sender: Id, id: string, text: string, sibling?: Parameters<Store["enqueue"]>[1], reconcile = false) {
      return enqueue({ kind: "peer", sender, id, text, existingOnly: reconcile ? true : undefined }, sibling);
    },
    report(id: ToolCallId, sender: Id, text: string) {
      if (!enqueue({ kind: "report", sender, id, text })) throw new Error("Nested report unavailable");
    },
    snapshot() {
      current();
      const batch = store.snapshot();
      let acknowledged = false;
      if (stopped || !pending || batch.entries.length !== pending) throw new Error("Worker inbox changed");
      return {
        entries: batch.entries,
        dispatch() {
          if (stopped) throw new Error("Worker inbox stopped");
          current();
          batch.dispatch();
          dispatched = batch.entries.length;
        },
        accept() {
          if (acknowledged) return;
          // The snapshot owns the dispatch claim. Retry only its acknowledgement
          // if SQLite committed but the caller did not receive confirmation.
          if (stopped) throw new Error("Worker inbox stopped");
          current();
          try { batch.accept(); }
          catch {
            if (stopped) throw new Error("Worker inbox stopped");
            current();
            batch.accept();
          }
          acknowledged = true;
          dispatched = 0;
          pending -= batch.entries.length;
        },
      };
    },
    async applied(count: number) {
      if (stopped) throw new Error("Worker inbox stopped");
      current();
      await notify(count);
    },
    seal() {
      // Close live admission without acknowledging or cancelling any claim.
      stopped = true;
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      store.cancel();
      pending = 0;
    },
  };
}
