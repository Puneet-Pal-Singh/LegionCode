import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { createLocalTurnAdmission } from "@legioncode/execution-engine/runtime/desktop/LocalTurnAdmission";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  ItemIdSchema, ProviderIdSchema, ThreadSchema, TurnAdmissionSchema,
  type HarnessNextSelection, type LifecycleEvent, type TurnAdmission, type TurnId,
} from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";

type Store = Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents" | "reviewTasks">;

export function reviewTaskId(parent: TurnAdmission, target: HarnessNextSelection, previous?: string) {
  return createHash("sha256").update(JSON.stringify(previous ? [parent.runAttemptId, target.harness, previous] : [parent.runAttemptId, target.harness])).digest("hex");
}

// A review is bounded and has no intermediate tool activity. Commit its answer
// and terminal pair together so recovery cannot see a partial successful reply.
async function commitReview(store: Store["lifecycleEvents"], events: readonly LifecycleEvent[]) {
  const first = events[0];
  if (!first) throw new Error("Missing review lifecycle events");
  try {
    const saved = await store.appendBatch(events);
    if (!isDeepStrictEqual(saved, events)) throw new Error("Review settlement receipt changed");
  } catch (error) {
    // An ambiguous receipt must not trigger another provider request or delivery.
    const page = await store.replay({
      turnId: first.turnId, afterSequence: first.sequence - 1, limit: events.length + 1, endAtTail: true,
    });
    if (page.nextSequence !== null || !isDeepStrictEqual(page.events, events)) throw error;
  }
}

/** Runtime-local controls. The admission and result live in the canonical store.
 * Restart reconciliation can settle a lost child, but never resends its patch. */
const controllers = new WeakMap<Store, Map<TurnId, AbortController>>();

export function interruptReview(store: Store, turn: TurnId) {
  const controller = controllers.get(store)?.get(turn);
  if (!controller) return false;
  controller.abort();
  return true;
}

export class ReviewChildren {
  private readonly active: Map<TurnId, AbortController>;
  constructor(
    private readonly persistence: Store,
    private readonly profileId: TurnAdmission["run"]["permissionProfileId"],
  ) {
    this.active = controllers.get(persistence) ?? new Map<TurnId, AbortController>();
    controllers.set(persistence, this.active);
  }

  control(parent: TurnAdmission, harness: string, cancel: boolean) {
    const entry = this.persistence.reviewTasks.list(parent.run.threadId).find(t =>
      t.attempt === parent.runAttemptId && t.parent === parent.turn.id && t.target.harness === harness);
    if (!entry) return "unknown";
    if (cancel && this.interrupt(entry.child)) return "cancelling";
    return entry.state;
  }

  interrupt(id: TurnId) {
    return interruptReview(this.persistence, id);
  }

  async open(parent: TurnAdmission, target: HarnessNextSelection, focus: string,
    controller: AbortController, patch: string, account: string | null, previous?: string) {
    const key = reviewTaskId(parent, target, previous);
    const now = new Date().toISOString();
    const thread = ThreadSchema.parse({
      id: "thr_" + key, parentThreadId: parent.run.threadId, userId: parent.run.userId,
      workspaceId: parent.run.workspaceId, title: target.harness + " review · " + target.modelId,
      titleSource: "user", status: "active", pinnedAt: null, archivedAt: null,
      activeRunId: null, activeLeafItemId: null, createdAt: now, updatedAt: now, lastEventSequence: 1,
    });
    const base = createLocalTurnAdmission({
      thread, workspaceId: thread.workspaceId, clientRequestId: "review-" + key,
      prompt: "Review the saved parent patch. Focus on " + focus + ". Read only.",
      configuration: { mode: "plan", productMode: "ask_always" },
      workerId: parent.run.workerId, permissionProfileId: this.profileId,
      providerId: ProviderIdSchema.parse(target.harness), modelId: target.modelId,
    }, "plan");
    const candidate = TurnAdmissionSchema.parse({
      ...base,
      run: { ...base.run, harnessSelection: { ...parent.run.harnessSelection, selection: target } },
      userMessage: { ...base.userMessage, content: { ...base.userMessage.content, reviewSource: parent.turn.id } },
    });
    const { admission, newlyAdmitted } = await this.persistence.turnAdmissions.admitReviewChild(parent.turn.id, candidate, { patch, account, focus, ...(previous ? { previous } : {}) });
    if (!newlyAdmitted) throw new Error("Review already admitted. Refusing to repeat provider delivery.");
    const { run, turn, runAttemptId } = admission;
    const journal = this.persistence.reviewTasks;
    const store = this.persistence.lifecycleEvents;
    const pending: LifecycleEvent[] = [];
    const owner = new RuntimeLifecycleCoordinator({
      sink: { appendBatch: async events => { pending.push(...events); return events; } },
      clock: { now: () => new Date().toISOString() },
      producerId: run.workerId, threadId: run.threadId, workspaceId: run.workspaceId,
      turnId: turn.id, runAttemptId, executionCapability: run.executionCapability,
    });
    this.active.set(turn.id, controller);
    const release = () => this.active.delete(turn.id);
    try {
      await owner.start();
      await commitReview(store, pending.splice(0));
    } catch (error) {
      release();
      throw error;
    }
    return {
      dispatch: () => journal.dispatch(turn.id),
      started: (receipt: string) => journal.started(turn.id, receipt),
      scope: { threadId: run.threadId, turnId: turn.id, runId: run.id, runAttemptId },
      async finish(outcome: { answer: string } | { failure: string; interrupted: boolean; retryable: boolean }) {
        // Claim the terminal decision synchronously. Stop cannot be accepted
        // after this point, including while the SQLite receipt is in flight.
        if (!release()) throw new Error("Review settlement already claimed");
        const cancelled = controller.signal.aborted;
        if ("failure" in outcome) journal.failure(turn.id, outcome.failure, outcome.retryable);
        if (cancelled || ("interrupted" in outcome && outcome.interrupted)) {
          await owner.interrupt("Review cancelled");
        } else if ("answer" in outcome) {
          await owner.complete(outcome.answer, ItemIdSchema.parse("itm_" + randomUUID().replaceAll("-", "")));
        } else {
          await owner.fail({ code: "worker_unavailable", retryable: false, correlationId: null,
            details: {}, message: outcome.failure });
        }
        await commitReview(store, pending);
        if (cancelled && "answer" in outcome) controller.signal.throwIfAborted();
      },
    };
  }
}
