import { builtinProviderRegistry } from "@repo/provider-core";
import type { RunInput } from "../types.js";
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

function wantsHighEffort(effort: unknown, supportsReasoning?: boolean): boolean {
  return supportsReasoning !== false &&
    (effort === "high" || effort === "xhigh" || effort === "max");
}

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
  const high = wantsHighEffort(effort, capabilities?.supportsReasoning);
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

/** Fix the output allowance at admission so estimation, compaction and
 * every provider attempt (including final recovery) agree on one cap. */
export function resolveNativeOutputBudget(
  input: Pick<RunInput, "providerId" | "modelId" | "runtimeModelId" | "metadata">,
  hasToolBudget: boolean,
) {
  const modelId = input.runtimeModelId ?? input.modelId;
  const model = input.providerId && modelId
    ? builtinProviderRegistry.getModel(input.providerId, modelId)
    : undefined;
  const metadata = z.object({
    contextWindowTokens: z.number().int().safe().positive().optional(),
    maxOutputTokens: z.number().int().safe().positive().optional(),
    modelCapabilities: BYOKModelCapabilitySchema.optional(),
  }).parse(input.metadata ?? {});
  const contextWindow = metadata.contextWindowTokens ?? model?.contextWindow;
  const supportsReasoning = metadata.modelCapabilities?.supportsReasoning ?? model?.supportsReasoning;
  const highEffort = wantsHighEffort(input.metadata?.reasoningEffort, supportsReasoning);
  // Preserve the compact answer allowance for ordinary chat. Tool batches
  // and high effort reasoning share the larger native reserve.
  const target = hasToolBudget || highEffort ? 8_192 : 4_096;
  const maxOutputTokens = Math.min(
    target,
    model?.maxOutputTokens ?? target,
    metadata.maxOutputTokens ?? target,
    contextWindow ? Math.max(1, Math.floor(contextWindow * 0.1)) : target,
  );
  const requestReasoningSummary = supportsReasoning === true && !!input.providerId &&
    (model?.supportsReasoningSummary ?? builtinProviderRegistry.getProvider(input.providerId)?.capabilities.reasoningSummary) === true;
  return { contextWindow, maxOutputTokens, requestReasoningSummary } as const;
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

  hasToolCapacity(count: number): boolean {
    return this.calls + count <= this.maxToolCalls;
  }

  admitBatch(ids: readonly string[]): "admitted" | "duplicate" | "limit" {
    if (!this.hasToolCapacity(ids.length)) return "limit";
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
