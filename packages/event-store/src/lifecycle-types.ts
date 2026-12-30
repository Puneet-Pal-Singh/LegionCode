import type { TurnId } from "@repo/platform-protocol";
import type { LifecycleEvent } from "@repo/platform-protocol/lifecycle";

export interface ReplayLifecycleEventsInput {
  readonly turnId: TurnId;
  readonly afterSequence: number | null;
  readonly limit: number;
  /** Transport consumers can resume from the last event even when a page
   * that exhausts the current stream has no continuation cursor. */
  readonly endAtTail?: boolean;
  /** Live readers only. Never hold an ordinary historical read. */
  readonly waitForChange?: boolean;
  readonly signal?: AbortSignal;
  /** Exact UTF-8 JSON bytes of { events, nextSequence }, excluding transport framing.
   * Omit for existing internal count-only replay. */
  readonly maxBytes?: number;
}

export interface ReplayLifecycleEventsResult {
  readonly events: readonly LifecycleEvent[];
  readonly nextSequence: number | null;
}

export interface LifecycleEventStore {
  readonly workerDelivery?: import("./worker-delivery.js").WorkerDeliveryStore;
  append(event: LifecycleEvent): Promise<LifecycleEvent>;
  /** Atomically append the entire batch at its declared stream sequences.
   * Exact retries return the committed events. Conflicting sequence claims must
   * reject without appending any part of the batch. */
  appendBatch(events: readonly LifecycleEvent[]): Promise<readonly LifecycleEvent[]>;
  replay(input: ReplayLifecycleEventsInput): Promise<ReplayLifecycleEventsResult>;
}
