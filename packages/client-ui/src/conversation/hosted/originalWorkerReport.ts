import { createLifecycleOrderingState, sameConversationScope, type AppServerClient } from "@legioncode/sdk";
import { acceptLifecycleReplayPage } from "@legioncode/sdk/platform/lifecycle-ordering";
import type { HostedSession } from "@repo/platform-protocol";
import { CloudWorkerActivity } from "./cloudWorkerActivity.js";
import { originalWorkerScope, workerLifecycle, type WorkerScope } from "./cloudWorkerScope.js";
import type { WorkerResult } from "./useCloudWorkerEvidence.js";

// Each explicit retry resumes only validated pages of the same attempt.
export class OriginalWorkerReport {
  private scope?: WorkerScope;
  private cursor = 0;
  private readonly activity = new CloudWorkerActivity();

  async read(client: AppServerClient, worker: HostedSession, cancel: AbortSignal): Promise<WorkerResult | null> {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(20_000)]);
    const scope = await originalWorkerScope(client, worker, signal);
    if (this.scope && !sameConversationScope(this.scope, scope)) throw new Error("Worker attempt changed");
    this.scope = scope;
    const lifecycle = workerLifecycle(client, scope, worker.userId);
    const limit = 128;
    for (let index = 0; index < 8; index++) {
      const order = createLifecycleOrderingState(scope.turnId, this.cursor, scope);
      const saved = await lifecycle.replayLifecycleEvents({
        turnId: scope.turnId, afterSequence: this.cursor, limit,
      }, { signal });
      signal.throwIfAborted();
      if (saved.events.length > limit) throw new Error("Worker replay exceeded page limit");
      const page = acceptLifecycleReplayPage(saved, order);
      for (const event of page.events) this.activity.accept(event);
      this.cursor = order.lastSequence;
      const outcome = this.activity.terminal;
      if (outcome) {
        if (outcome !== "Completed" && outcome !== "Failed") return null;
        const { answer, issue } = this.activity.snapshot();
        return { turn: scope.turnId, outcome, answer, issue };
      }
      if (page.nextSequence === null) break;
    }
    throw new Error("Original worker history incomplete");
  }
}
