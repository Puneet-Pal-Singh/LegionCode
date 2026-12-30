import type { TurnId } from "@repo/platform-protocol";
import type { LifecycleEvent } from "@repo/platform-protocol/lifecycle";
import type { LifecycleEventStore, ReplayLifecycleEventsInput } from "./lifecycle-types.js";

// Cover the SDK's entire idle interval so slow model responses do
// not fall into a gap between the server timeout and the next read.
const MAX_WAIT_MS = 500;
const MAX_READERS = 128;

/** A wakeup carries no data. Only a fresh read of committed events advances
 * the caller's cursor. A timeout lets readers discover writes by other owners. */
export function withLiveLifecycleReads(store: LifecycleEventStore): LifecycleEventStore & {
  invalidate(event: LifecycleEvent): void;
} {
  type Wake = (sequence: number) => void;
  const readers = new Map<TurnId, Set<Wake>>();
  let count = 0;

  function notify(event: LifecycleEvent) {
    readers.get(event.turnId)?.forEach(wake => wake(event.sequence));
  }

  async function replay(input: ReplayLifecycleEventsInput) {
    const { waitForChange, signal, ...query } = input;
    signal?.throwIfAborted();
    if (!waitForChange || count >= MAX_READERS) return store.replay(query);

    const pending = readers.get(query.turnId) ?? new Set<Wake>();
    let resume!: (changed: boolean) => void;
    const changed = new Promise<boolean>(resolve => { resume = resolve; });
    const wake = (sequence: number) => {
      if (sequence > (query.afterSequence ?? 0)) resume(true);
    };
    const stop = () => resume(false);
    // Subscribe before querying so an append during the read cannot be lost.
    pending.add(wake);
    readers.set(query.turnId, pending);
    count++;
    const timer = setTimeout(stop, MAX_WAIT_MS);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      const page = await store.replay(query);
      signal?.throwIfAborted();
      if (page.events.length || page.nextSequence !== null) return page;
      const advanced = await changed;
      signal?.throwIfAborted();
      return advanced ? store.replay(query) : page;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      pending.delete(wake);
      if (!pending.size) readers.delete(query.turnId);
      count--;
    }
  }

  return {
    replay,
    workerDelivery: store.workerDelivery?.bind(store),
    invalidate: notify,
    async append(event) {
      const saved = await store.append(event);
      notify(saved);
      return saved;
    },
    async appendBatch(events) {
      const saved = await store.appendBatch(events);
      saved.forEach(notify);
      return saved;
    },
  };
}
