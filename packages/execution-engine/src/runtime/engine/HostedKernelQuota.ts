import { MAX_DIRECT_WORKERS, type ObservedDelegation } from "@repo/platform-protocol";
import { decideDirectGrants, type WorkerLimits, type WorkerWindow } from "./WorkerGrants.js";
import type { KernelWorkerQuota, WorkerUsage } from "./KernelWorkerQuota.js";

// A direct generation and all of its descendants share one allocation.
// The session owns the lifetime balance, including restored generations.
export class HostedKernelQuota {
  private readonly direct = new Set<string>();
  private readonly charges: WorkerUsage[] = [];

  constructor(readonly ceiling: WorkerLimits, private readonly execution: KernelWorkerQuota) {}

  readonly usage = (): WorkerUsage => this.charges.reduce((sum, charge) => ({
    steps: sum.steps + charge.steps, tools: sum.tools + charge.tools,
    output_tokens: sum.output_tokens + charge.output_tokens, delegations: 0,
  }), { steps: 0, tools: 0, output_tokens: 0, delegations: 0 });

  plan(parent: WorkerWindow, request?: WorkerLimits, followup = false) {
    const used = this.usage();
    const room = {
      steps: parent.steps - used.steps, tools: parent.tools - used.tools,
      output_tokens: parent.output_tokens - used.output_tokens,
    };
    // The kernel already charged the launch batch. Keep coordination once
    // and divide free room across possible direct siblings. Follow-ups use
    // their verified balance intersected with this generation's window.
    const admitted = followup ? 0 : this.direct.size;
    for (let slots = followup ? 1 : MAX_DIRECT_WORKERS - admitted; slots > 0; slots--) {
      const result = decideDirectGrants(room, admitted, slots, [{ owner: this.ceiling, request }]);
      if (!result.ok) continue;
      const grant = result.value[0]!;
      return { grant, window: {
        steps: grant.max_steps, tools: grant.max_tools, output_tokens: grant.max_output_tokens,
      }, slots };
    }
  }

  started(id: string) {
    this.direct.add(id);
  }

  hold(window: WorkerWindow, signal: AbortSignal) {
    signal.throwIfAborted();
    const charge = { ...window, delegations: 0 };
    this.charges.push(charge);
    let steps = 0;
    let output = 0;
    let settled = false;
    const settle = () => {
      settled = true;
      charge.steps = steps;
      charge.output_tokens = output;
      charge.tools = 0;
    };
    const canInspect = (count: number) => !settled && !signal.aborted && count <= charge.tools;
    return {
      settle,
      observe: (event: ObservedDelegation) => {
        if (event.parentDelegationId) return;
        if (event.status === "completed" || event.status === "failed" || event.status === "interrupted") settle();
      },
      account: (tokens: number) => {
        output += Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : window.output_tokens;
        // Unusable responses can be accounted after a failure observation.
        charge.output_tokens = settled ? output : Math.max(output, window.output_tokens);
      },
      controls: {
        window, steps: window.steps, canInspect,
        liveWindow: () => ({
          steps: settled || signal.aborted ? 0 : window.steps - steps,
          tools: charge.tools, output_tokens: Math.max(0, window.output_tokens - output),
        }),
        countStep: () => {
          signal.throwIfAborted();
          if (settled || steps >= window.steps) throw new Error("Worker step allowance exhausted");
          steps++;
        },
        admit: (ids: string[]) => {
          if (!canInspect(ids.length)) return false;
          // Move these calls from the hold into the shared replay tracker.
          charge.tools -= ids.length;
          if (this.execution.admitBatch(ids) === "admitted") return true;
          charge.tools += ids.length;
          return false;
        },
      },
    };
  }
}
