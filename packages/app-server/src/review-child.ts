import { createHash, randomUUID } from "node:crypto";
import { createLocalTurnAdmission } from "@legioncode/execution-engine/runtime/desktop/LocalTurnAdmission";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  ItemIdSchema, ProviderIdSchema, ThreadSchema, TurnAdmissionSchema,
  type HarnessNextSelection, type TurnAdmission, type TurnId,
} from "@repo/platform-protocol";
import { RuntimeLifecycleCoordinator } from "@repo/runtime-kernel";

type Store = Pick<LocalPersistence, "turnAdmissions" | "lifecycleEvents">;

export function reviewTaskId(parent: TurnAdmission, target: HarnessNextSelection) {
  return createHash("sha256").update(JSON.stringify([parent.runAttemptId, target.harness])).digest("hex");
}

/** Runtime-local controls. The admission and result live in the canonical store.
 * Restart reconciliation can settle a lost child, but never resends its patch. */
export class ReviewChildren {
  private readonly active = new Map<TurnId, AbortController>();
  constructor(
    private readonly persistence: Store,
    private readonly profileId: TurnAdmission["run"]["permissionProfileId"],
  ) {}

  interrupt(id: TurnId) {
    const control = this.active.get(id);
    if (!control) return false;
    control.abort();
    return true;
  }

  async open(parent: TurnAdmission, target: HarnessNextSelection, focus: string,
    controller: AbortController) {
    const key = reviewTaskId(parent, target);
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
    const { admission, newlyAdmitted } = await this.persistence.turnAdmissions.admitReviewChild(parent.turn.id, candidate);
    if (!newlyAdmitted) throw new Error("Review already admitted. Refusing to repeat provider delivery.");
    const { run, turn, runAttemptId } = admission;
    const owner = new RuntimeLifecycleCoordinator({
      sink: this.persistence.lifecycleEvents, clock: { now: () => new Date().toISOString() },
      producerId: run.workerId, threadId: run.threadId, workspaceId: run.workspaceId,
      turnId: turn.id, runAttemptId, executionCapability: run.executionCapability,
    });
    this.active.set(turn.id, controller);
    const release = () => { this.active.delete(turn.id); };
    try {
      await owner.start();
    } catch (error) {
      release();
      throw error;
    }
    return {
      scope: { threadId: run.threadId, turnId: turn.id, runId: run.id, runAttemptId },
      async finish(outcome: { answer: string } | { failure: string; interrupted: boolean }) {
        release();
        if ("answer" in outcome) {
          await owner.complete(outcome.answer, ItemIdSchema.parse("itm_" + randomUUID().replaceAll("-", "")), () => true);
        } else if (outcome.interrupted) {
          await owner.interrupt("Review cancelled");
        } else {
          await owner.fail({ code: "worker_unavailable", retryable: false, correlationId: null,
            details: {}, message: outcome.failure });
        }
      },
    };
  }
}
