import {
  ContextBudgetSnapshotSchema,
  type ContextBudgetSnapshot,
  type UsageCostSnapshot,
} from "@repo/platform-protocol";

/**
 * The effective input budget already reserves output space. Compare it
 * with this call's inclusive input. Component counts remain estimates.
 */
export function reconcileProviderContextBudget(
  budget: ContextBudgetSnapshot | undefined,
  usage: UsageCostSnapshot,
): ContextBudgetSnapshot | undefined {
  if (!budget) return undefined;
  const estimate = usage.requestEstimate;
  const reportedInput = usage.measurementSource === "provider" || usage.reportedSide === "input";
  const tokensUsed = reportedInput ? usage.inputTokens : estimate?.inputTokens ?? usage.inputTokens;
  return ContextBudgetSnapshotSchema.parse({
    ...budget,
    ...(estimate ? {
      systemTokens: estimate.systemTokens,
      conversationTokens: estimate.conversationTokens,
      toolDefinitionTokens: estimate.toolDefinitionTokens,
      attachmentTokens: estimate.attachmentTokens,
      repositoryContextTokens: estimate.skillTokens,
      skillTokens: estimate.skillTokens,
    } : {}),
    tokensUsed,
    tokensRemaining: Math.max(0, budget.effectiveInputBudget - tokensUsed),
    utilizationPercent: Math.min(
      100,
      (tokensUsed / Math.max(1, budget.effectiveInputBudget)) * 100,
    ),
    measurementSource: usage.reportedSide === "input" ? "provider" : usage.measurementSource,
  });
}
