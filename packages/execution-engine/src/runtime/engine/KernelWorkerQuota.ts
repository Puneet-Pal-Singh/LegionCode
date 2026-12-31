import { MAX_DIRECT_WORKERS, MAX_NESTED_WORKERS } from "@repo/platform-protocol";
import { ExecutionBudgetTracker, type ExecutionBudget } from "./NativeProviderStepBudget.js";
import { validWindow, type WorkerLimits, type WorkerWindow } from "./WorkerGrants.js";

export type WorkerUsage = WorkerWindow & { delegations: number };

export function workerCeiling(enabled: boolean): Required<WorkerLimits> {
  // A ceiling alone grants nothing. WorkerGrants requires a positive
  // assignment request, including explicit depth for a second hop.
  return {
    max_steps: 32, max_tools: 48, max_output_tokens: 65536,
    max_followups: MAX_DIRECT_WORKERS,
    max_delegations: enabled ? MAX_NESTED_WORKERS : 0,
    max_depth: enabled ? 2 : 0,
    max_fanout: enabled ? MAX_NESTED_WORKERS : 0,
  };
}

// Include worker holds in ordinary batch admission and in WorkerEdits'
// during-wait admissions. Keep the parent's own counters separate so the
// supervisor can plan against them without deducting its ledger twice.
export class KernelWorkerQuota extends ExecutionBudgetTracker {
  private parentOutput = 0;
  usage?: () => WorkerUsage;

  constructor(private readonly limits: ExecutionBudget, settled: Iterable<string>) {
    super(limits, settled);
  }

  get charged(): WorkerUsage {
    const used = this.usage?.() ?? { steps: 0, tools: 0, output_tokens: 0, delegations: 0 };
    if (!validWindow(used) || !Number.isSafeInteger(used.delegations) || used.delegations < 0)
      throw new Error("Invalid worker accounting");
    return used;
  }

  override hasToolCapacity(...args: Parameters<ExecutionBudgetTracker["hasToolCapacity"]>) {
    args[0] += this.charged.tools;
    return super.hasToolCapacity(...args);
  }

  // Ask the tracker directly so all of its reservations and admissions
  // remain authoritative. Only the worker ledger is excluded here.
  private parentTools() {
    let free = 0;
    let upper = this.limits.maxToolCalls;
    while (free < upper) {
      const count = Math.ceil((free + upper) / 2);
      if (super.hasToolCapacity(count)) free = count;
      else upper = count - 1;
    }
    return free;
  }

  recordOutput(tokens: number, cap: number) {
    this.parentOutput += Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : cap;
  }

  parentWindow(steps: number, cap: number, reservedCalls: number): WorkerWindow {
    return {
      steps: Math.max(0, this.limits.maxSteps - steps),
      tools: Math.max(0, this.parentTools() - reservedCalls),
      output_tokens: Math.max(0, this.limits.maxSteps * cap - this.parentOutput),
    };
  }
}

// Only counts cross the correction boundary. Never echo tasks, evidence,
// provider arguments or private worker handles in a terminal diagnostic.
export function rejectedWorkers(calls: readonly { toolName: string; args: Record<string, unknown> }[]) {
  let workspace = 0;
  let evidence = 0;
  let followups = 0;
  for (const { toolName, args } of calls) {
    if (toolName === "spawn_agent" || toolName === "subagent_spawn") workspace++;
    if (toolName === "spawn_agents" && Array.isArray(args.tasks)) evidence += args.tasks.length;
    if (toolName === "followup_task" || (toolName === "send_message" && args.kind !== "answer" &&
        (args.mode === "wake_idle" || args.mode === "new_turn"))) followups++;
  }
  const counts = (kind: string, n: number) => n ? " " + kind + " requested " + n + ", started 0, shortfall " + n + "." : "";
  return counts("Workspace workers", workspace) + counts("Evidence reviews", evidence) + counts("Follow-ups", followups);
}
