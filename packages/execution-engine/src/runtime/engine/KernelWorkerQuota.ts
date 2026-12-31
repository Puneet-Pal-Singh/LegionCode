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
  private parentCalls = 0;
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

  override hasToolCapacity(count: number) {
    return super.hasToolCapacity(count + this.charged.tools);
  }

  override admitBatch(ids: readonly string[]) {
    const result = super.admitBatch(ids);
    if (result === "admitted") this.parentCalls += ids.length;
    return result;
  }

  recordOutput(tokens: number, cap: number) {
    this.parentOutput += Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : cap;
  }

  parentWindow(steps: number, cap: number, reservedCalls: number): WorkerWindow {
    return {
      steps: Math.max(0, this.limits.maxSteps - steps),
      tools: Math.max(0, this.limits.maxToolCalls - this.parentCalls - reservedCalls),
      output_tokens: Math.max(0, this.limits.maxSteps * cap - this.parentOutput),
    };
  }
}
