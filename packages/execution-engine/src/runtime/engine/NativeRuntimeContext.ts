import type { CoreMessage, CoreTool } from "ai";
import {
  CONTEXT_COMPACTION_SUMMARY_MAX_CHARS,
  ContextBudgetSnapshotSchema,
  JsonRecordSchema,
} from "@repo/platform-protocol";
import type {
  ContextAssemblyPort,
  ContextCompactionPort,
  ToolResult,
} from "@repo/runtime-kernel";
import type { RunInput } from "../types.js";
import { buildAgenticLoopSystemPrompt } from "./AgenticLoop.js";
import {
  buildProviderContextMessages,
  compactionMarker,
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
    assemble: async ({ toolResults, previousContext }) => {
      const compactedContext = previousContext?.metadata.compactedContext;
      const retained = typeof compactedContext === "string" ? { compactedContext } : {};
      const transcript = await readMessages(toolResults);
      const messages = typeof compactedContext === "string"
        ? buildProviderContextMessages({ messages: transcript, compactedContext })
        : transcript;
      const repositoryText = JSON.stringify(input.repositoryContext ?? {});
      const conversationTokens = estimateConversationTokens(messages);
      // Preserve the cost of persistent reference material through compaction
      // without placing its contents in the serializable context metadata.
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
      const contextWindowLimit = readPositiveInteger(
        input.metadata?.contextWindowTokens,
      );
      if (!contextWindowLimit) {
        return {
          instructions: input.prompt,
          metadata: JsonRecordSchema.parse({
            ...retained,
            repositoryContext: input.repositoryContext ?? {},
          }),
        };
      }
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
          ...retained,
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
  return {
    compact: async ({ context, turn, overflow, mode }) => {
      await readMessages();
      const taskContext = await readTaskContext();
      const previous = context.metadata.compactedContext;
      const current = buildProviderContextMessages({
        ...taskContext,
        compactedContext: typeof previous === "string" ? previous : null,
      });
      const tight =
        overflow || (typeof previous === "string" && previous.startsWith("overflow:"));
      const compactedContext = compactionMarker(taskContext, tight);
      const compactedMessages = buildProviderContextMessages({
        ...taskContext,
        compactedContext,
      });
      const conversationTokens = estimateConversationTokens(compactedMessages);
      const attachmentTokens = estimateAttachmentTokens(compactedMessages);
      // Compare like-for-like projections even without a model window or when
      // the last published snapshot measured a different provider request.
      const previousTokens = estimateConversationTokens(current) + estimateAttachmentTokens(current);
      const summary = summarizeConversationForCompaction(
        taskContext.messages,
        input.prompt,
        taskContext.activeTaskStartIndex,
      );
      if (conversationTokens + attachmentTokens >= previousTokens) {
        // A manual request can checkpoint progress on an already compacted
        // transcript. Never replace the current input or retry on a no-op.
        if (mode === "manual" && typeof previous === "string") {
          return {
            unchanged: true,
            preservedContextReference: `context:${turn.id}:${previous}`,
            summary: `Kept current compaction. ${summary}`.slice(0, CONTEXT_COMPACTION_SUMMARY_MAX_CHARS),
          };
        }
        return null;
      }
      const budget = context.budgetSnapshot;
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
      return {
        context: {
          instructions: context.instructions,
          metadata: JsonRecordSchema.parse({
            ...context.metadata,
            compactedContext,
            compactedTurnId: turn.id,
          }),
          ...(compactedBudget ? { budgetSnapshot: compactedBudget } : {}),
          ...(context.usage ? { usage: context.usage } : {}),
        },
        preservedContextReference: `context:${turn.id}:${compactedContext}`,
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
