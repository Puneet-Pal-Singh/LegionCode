import { CloseDeviceSlotSchema, type CloseDeviceSlot, type PrivateReviewResult } from "@repo/platform-protocol";
import type { LocalTurnServiceOptions } from "./local-turns.js";
import { AppServerOperationError } from "./server.js";

type Journal = NonNullable<LocalTurnServiceOptions["deviceSlots"]>;
type Review = {
  slots: CloseDeviceSlot[];
  closing: boolean;
  pending?: Promise<string[]>;
  admitted?: string[];
};

// Only the local turn owner creates entries, from the kernel's winning
// decision. Keep assignment bodies out of the journal and the host channel.
export class LocalReviewClosures {
  private readonly reviews = new Map<string, Review>();
  stopped = false;

  constructor(private readonly journal: Journal | undefined) {}

  async read(result: PrivateReviewResult, finalize?: string): Promise<PrivateReviewResult> {
    const decision = result.decision;
    if (finalize && decision?.id !== finalize) throw new AppServerOperationError(409, "conflict", "Review changed");
    if (!decision?.target) return result;
    const { workspaceId } = decision.target;
    const journal = this.journal;
    if (!journal) throw new AppServerOperationError(503, "server_unavailable", "Worker closure unavailable");
    const key = JSON.stringify([result.requestId, decision.id]);
    let review = this.reviews.get(key);
    if (!review) {
      const slots = decision.slots.flatMap(slot => "dispatch" in slot ? [CloseDeviceSlotSchema.parse({
        review: "close-device-slot", workspaceId, sessionId: slot.sessionId, dispatch: slot.dispatch,
      })] : []);
      for (const slot of slots) journal.track(slot);
      review = { slots, closing: false };
      this.reviews.set(key, review);
    }
    if (finalize) await this.close(review, journal);
    if (this.stopped) throw new AppServerOperationError(409, "conflict", "This turn is stopping");
    return review.admitted ? { ...result, deviceClosure: "closed", admitted: review.admitted }
      : review.closing ? { ...result, deviceClosure: "closing" } : result;
  }

  private async close(review: Review, journal: Journal) {
    if (review.admitted) return;
    review.closing = true;
    review.pending ??= Promise.all(review.slots.map(async slot =>
      await journal.close(slot) ? [slot.sessionId] : [])).then(rows => rows.flat())
      .finally(() => { delete review.pending; });
    review.admitted = await review.pending;
  }

  stop() {
    this.stopped = true;
    if (!this.journal) return;
    for (const review of this.reviews.values()) {
      // Offline closures remain journaled. Never hold the local interrupt.
      void this.close(review, this.journal).catch(() => undefined);
    }
  }
}
