import type { CoreMessage, CoreTool } from "ai";
import {
  ContextBudgetSnapshotSchema,
  JsonRecordSchema,
} from "@repo/platform-protocol";
import type {
  ContextAssemblyPort,
  ContextCompactionPort,
  RuntimeContext,
  ToolResult,
} from "@repo/runtime-kernel";
import type { RunInput } from "../types.js";
import { buildAgenticLoopSystemPrompt } from "./AgenticLoop.js";
import {
  buildProviderContextMessages,
  estimateConversationTokens,
  estimateAttachmentTokens,
  summarizeConversationForCompaction,
} from "./NativeProviderContextMessages.js";

export function createNativeContextAssembly(
  input: RunInput,
  readMessages: (
    toolResults?: readonly ToolResult[],
  ) => Promise<readonly CoreMessage[]>,
  tools: Readonly<Record<string, CoreTool>>,
  skillContextTokens = 0,
): ContextAssemblyPort {
  return {
    assemble: async ({ toolResults }) => {
      const messages = await readMessages(toolResults);
      const contextWindowLimit = readPositiveInteger(
        input.metadata?.contextWindowTokens,
      );
      if (!contextWindowLimit) {
        return {
          instructions: input.prompt,
          metadata: JsonRecordSchema.parse({
            repositoryContext: input.repositoryContext ?? {},
          }),
        };
      }
      const repositoryText = JSON.stringify(input.repositoryContext ?? {});
      const conversationTokens = estimateConversationTokens(messages);
      // Count the provider-only skill reference without putting its contents into replay metadata.
      const repositoryContextTokens = Math.ceil(repositoryText.length / 4) + skillContextTokens;
      const systemTokens = Math.ceil(
        buildAgenticLoopSystemPrompt({
          finalSynthesisOnly: false,
          requiresMutation: false,
          completedMutatingToolCount: 0,
          completedReadOnlyToolCount: 0,
          explicitCiLogRequest: false,
          encounteredCiLogsAuthorizationBoundary: false,
          attemptedCiLogsCliFallback: false,
        }).length / 4,
      );
      const toolDefinitionTokens = Math.ceil(JSON.stringify(tools).length / 4);
      const attachmentTokens = estimateAttachmentTokens(messages);
      const reservedOutputTokens = Math.min(
        8_192,
        Math.floor(contextWindowLimit * 0.1),
      );
      const safetyReserveTokens = Math.min(
        4_096,
        Math.floor(contextWindowLimit * 0.05),
      );
      const effectiveInputBudget = Math.max(
        1,
        contextWindowLimit - reservedOutputTokens - safetyReserveTokens,
      );
      const tokensUsed =
        systemTokens +
        conversationTokens +
        attachmentTokens +
        toolDefinitionTokens +
        repositoryContextTokens;
      const snapshot = ContextBudgetSnapshotSchema.parse({
        providerId: input.providerId ?? "unknown",
        modelId: input.runtimeModelId ?? input.modelId ?? "unknown",
        contextWindowLimit,
        systemTokens,
        conversationTokens,
        toolDefinitionTokens,
        attachmentTokens,
        repositoryContextTokens,
        reservedOutputTokens,
        safetyReserveTokens,
        effectiveInputBudget,
        tokensUsed,
        tokensRemaining: Math.max(0, effectiveInputBudget - tokensUsed),
        utilizationPercent: Math.min(
          100,
          (tokensUsed / effectiveInputBudget) * 100,
        ),
        warningThresholdPercent: 70,
        automaticCompactionThresholdPercent: 90,
        measurementSource: "estimate",
      });
      return {
        instructions: input.prompt,
        metadata: JsonRecordSchema.parse({
          repositoryContext: input.repositoryContext ?? {},
        }),
        budgetSnapshot: snapshot,
      };
    },
  };
}

export function createNativeContextCompaction(
  input: RunInput,
  readMessages: (
    toolResults?: readonly ToolResult[],
  ) => Promise<readonly CoreMessage[]>,
  readTaskContext: () => Promise<{
    readonly messages: readonly CoreMessage[];
    readonly activeTaskStartIndex: number;
  }>,
): ContextCompactionPort {
  function withLiveBudget(
    context: RuntimeContext,
    taskContext: Awaited<ReturnType<typeof readTaskContext>>,
    summary: string,
  ): RuntimeContext {
    const budget = context.budgetSnapshot;
    const compactedMessages = buildProviderContextMessages({
      messages: taskContext.messages,
      compactedContext: summary,
      activeTaskStartIndex: taskContext.activeTaskStartIndex,
    });
    const conversationTokens = estimateConversationTokens(compactedMessages);
    const attachmentTokens = estimateAttachmentTokens(compactedMessages);
    const compactedTokens =
      conversationTokens +
      attachmentTokens +
      (budget?.systemTokens ?? 0) +
      (budget?.toolDefinitionTokens ?? 0) +
      (budget?.repositoryContextTokens ?? 0);
    const compactedBudget = budget
      ? ContextBudgetSnapshotSchema.parse({
          ...budget,
          conversationTokens,
          attachmentTokens,
          measurementSource: "estimate",
          tokensUsed: compactedTokens,
          tokensRemaining: Math.max(
            0,
            budget.effectiveInputBudget - compactedTokens,
          ),
          utilizationPercent: Math.min(
            100,
            (compactedTokens / budget.effectiveInputBudget) * 100,
          ),
        })
      : undefined;
    return { ...context, ...(compactedBudget ? { budgetSnapshot: compactedBudget } : {}) };
  }

  return {
    async refresh(context, toolResults) {
      const summary = context.metadata.compactedContext;
      if (typeof summary !== "string") throw new Error("Compacted context is missing its summary");
      await readMessages(toolResults);
      return withLiveBudget(context, await readTaskContext(), summary);
    },
    compact: async ({ context, turn }) => {
      await readMessages();
      const taskContext = await readTaskContext();
      const summary = summarizeConversationForCompaction(
        taskContext.messages,
        input.prompt,
        taskContext.activeTaskStartIndex,
      );
      return {
        context: withLiveBudget({
          ...context,
          metadata: JsonRecordSchema.parse({
            ...context.metadata,
            compactedContext: summary,
            compactedTurnId: turn.id,
          }),
        }, taskContext, summary),
        preservedContextReference: `context:${turn.id}:compacted`,
        summary,
      };
    },
  };
}

function readPositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}
