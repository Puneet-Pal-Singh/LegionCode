import { BYOKModelCapabilitySchema } from "@repo/shared-types";
import { z } from "zod";

export interface ExecutionBudget {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
}

const stepLimit = z.number().int().min(1).max(128);
const callLimit = z.number().int().min(0).max(400);
const limits = z.object({
  agenticLoopMaxSteps: stepLimit.optional(),
  agenticLoopMaxToolCalls: callLimit.optional(),
});

/** Each model response counts as one step, regardless of batch size.
 * Explicit limits constrain this turn and never expand the safety envelope.
 */
export function resolveExecutionBudget(
  metadata: Record<string, unknown> | undefined,
  task: "answer" | "inspect" | "build",
): ExecutionBudget {
  const flags = limits.parse(metadata?.featureFlags ?? {});
  const capabilities = BYOKModelCapabilitySchema.optional().parse(
    metadata?.modelCapabilities,
  );
  const effort = metadata?.reasoningEffort;
  const reasoning = capabilities?.supportsReasoning !== false;
  const high =
    reasoning && (effort === "high" || effort === "xhigh" || effort === "max");
  const low = effort === "minimal" || effort === "low" || effort === "none";
  const answerOnly =
    task === "answer" ||
    capabilities?.supportsTools === false ||
    flags.agenticLoopMaxToolCalls === 0;
  const base = task === "inspect" ? 40 : 64;
  const adaptive = high
    ? base * 2
    : low
      ? Math.ceil(base * 0.75)
      : capabilities?.supportsReasoning
        ? base + 16
        : base;
  const maxSteps = Math.min(
    answerOnly ? 3 : adaptive,
    flags.agenticLoopMaxSteps ?? 128,
  );
  return {
    maxSteps,
    maxToolCalls: answerOnly
      ? 0
      : Math.min(
          flags.agenticLoopMaxToolCalls ?? 400,
          Math.max(100, maxSteps * 16),
        ),
  };
}

/** Only explicit provider finish signals establish truncation. */
export function reachedModelOutputLimit(reason: string | undefined): boolean {
  return (
    reason === "length" ||
    reason === "max_tokens" ||
    reason === "max_output_tokens"
  );
}

/** Admission is atomic. Prior results protect against replay without charging
 * their calls to the new turn. The kernel separately counts actual dispatches.
 */
export class ExecutionBudgetTracker {
  private readonly seen: Set<string>;
  private readonly maxSteps: number;
  private readonly maxToolCalls: number;
  private calls = 0;
  private batches = 0;

  constructor(budget: ExecutionBudget, settled: Iterable<string> = []) {
    this.maxSteps = stepLimit.parse(budget.maxSteps);
    this.maxToolCalls = callLimit.parse(budget.maxToolCalls);
    this.seen = new Set(settled);
  }

  canRequestModel(stepsExecuted: number): boolean {
    return stepsExecuted < this.maxSteps;
  }

  admitBatch(ids: readonly string[]): "admitted" | "duplicate" | "limit" {
    if (this.calls + ids.length > this.maxToolCalls) return "limit";
    if (
      new Set(ids).size !== ids.length ||
      ids.some((id) => this.seen.has(id))
    ) {
      return "duplicate";
    }
    for (const id of ids) this.seen.add(id);
    this.calls += ids.length;
    if (ids.length) this.batches += 1;
    return "admitted";
  }

  snapshot() {
    return {
      maxSteps: this.maxSteps,
      maxToolCalls: this.maxToolCalls,
      toolBatches: this.batches,
    };
  }
}
