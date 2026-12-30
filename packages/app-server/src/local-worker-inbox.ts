import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { WorkerMailbox } from "@legioncode/execution-engine/runtime/engine/WorkerMailbox";
import type { LocalChildChannel } from "@legioncode/execution-engine/runtime/engine/KernelAgenticProvider";
import type { LocalPersistence } from "@repo/event-store/local";
import type { ObservedDelegation, ToolCallId } from "@repo/platform-protocol";

type Id = ObservedDelegation["delegationId"];
type Store = ReturnType<LocalPersistence["childResults"]["workerInbox"]>;

// Bind the actual contact, never a sender extracted from model text. Current
// dev1 forwards only text. Check the explicit ID too when the router supplies it.
export class LocalWorkerMailbox extends WorkerMailbox {
  readonly sender = new AsyncLocalStorage<{ id: Id; owner?: Id; turn: string; message: string }>();

  override connect(...args: Parameters<WorkerMailbox["connect"]>) {
    const [id, , , owner] = args;
    const contact = super.connect(...args);
    return {
      disconnect: contact.disconnect,
      handle: (...input: Parameters<typeof contact.handle>) => {
        const [, , turn, call] = input;
        if (!call.trim() || call.length > 512) return Promise.resolve({ error: "Invalid worker call identity." });
        // Match workerMessageId on the incoming hosted router. Remove the
        // local derivation once all supported routers pass the scoped ID.
        const message = "toolcall_" + createHash("sha256").update(JSON.stringify([id, turn, call])).digest("hex");
        return this.sender.run({ id, owner, turn, message }, () => contact.handle(...input));
      },
    };
  }
}

export function localInbox(store: Store, current: () => void) {
  // A live count wakes the provider. Only SQLite holds pending bodies and
  // selects which entries cross the dispatch fence.
  let pending = 0;
  let stopped = false;
  let notify: LocalChildChannel["inbox"]["applied"] | undefined;
  const enqueue = (...args: Parameters<Store["enqueue"]>) => {
    if (stopped) return false;
    current();
    const result = store.enqueue(...args);
    if (result === "queued") pending++;
    return result !== "rejected";
  };
  return {
    get length() { return pending; },
    parent(id: ToolCallId, text: string, applied: LocalChildChannel["inbox"]["applied"]) {
      if (!enqueue({ kind: "parent", id, text })) return false;
      notify = applied;
      return true;
    },
    receive(sender: Id, id: string, text: string, sibling?: Parameters<Store["enqueue"]>[1]) {
      return enqueue({ kind: "peer", sender, id, text }, sibling);
    },
    report(id: ToolCallId, sender: Id, text: string) {
      if (!enqueue({ kind: "report", sender, id, text })) throw new Error("Nested report unavailable");
    },
    snapshot() {
      current();
      const batch = store.snapshot();
      if (stopped || !pending || batch.entries.length !== pending) throw new Error("Worker inbox changed");
      return {
        entries: batch.entries,
        dispatch() {
          current();
          batch.dispatch();
        },
        accept() {
          current();
          batch.accept();
          pending -= batch.entries.length;
        },
      };
    },
    async applied(count: number) {
      if (!notify) throw new Error("Missing worker observer");
      await notify(count);
    },
    cancel() {
      if (stopped) return;
      stopped = true;
      store.cancel();
      pending = 0;
      notify = undefined;
    },
  };
}
