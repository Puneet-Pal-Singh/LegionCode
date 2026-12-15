import { BYOKModelCapabilitySchema } from "@repo/shared-types";
import { z } from "zod";

export interface ExecutionBudget {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
}

const limits = z.object({
  agenticLoopMaxSteps: z.number().int().min(1).max(128).optional(),
  agenticLoopMaxToolCalls: z.number().int().min(0).max(400).optional(),
});

/** A step buys one model response. Each tool in its batch consumes a call.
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

export function shouldForceNativeFinalSynthesis(
  stepsExecuted: number,
  maxSteps: number,
): boolean {
  return stepsExecuted >= Math.max(0, maxSteps - 1);
}
