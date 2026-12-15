import type { CoreMessage, CoreTool } from "ai";
import {
  CONTEXT_COMPACTION_SUMMARY_MAX_CHARS,
  ContextBudgetSnapshotSchema,
  JsonRecordSchema,
} from "@repo/platform-protocol";
import type {
  ContextAssemblyPort,
  ContextCompactionPort,
} from "@repo/runtime-kernel";
import { estimateRequest } from "../llm/RequestAccounting.js";
import { buildAgenticLoopWorkspaceContext } from "./RunContinuationContext.js";
import type {
  KernelAgenticProvider,
  KernelAgenticProviderOptions,
} from "./KernelAgenticProvider.js";
import type { RunInput } from "../types.js";
import { buildAgenticLoopSystemPrompt } from "./AgenticLoop.js";
import {
  buildProviderContextMessages,
  compactionMarker,
  summarizeConversationForCompaction,
} from "./NativeProviderContextMessages.js";

export function createNativeContextPorts(
  input: RunInput,
  provider: Pick<
    KernelAgenticProvider,
    "readContextMessages" | "readTaskContextProjection"
  >,
  tools: Readonly<Record<string, CoreTool>>,
  {
    skills,
    workspaceHints,
  }: {
    skills?: string;
    workspaceHints?: KernelAgenticProviderOptions["workspaceHints"];
  },
) {
  // Both projections use the same route, system prompt, tool schemas and
  // out-of-transcript skill prefix as the native provider request.
  function measure(messages: readonly CoreMessage[]) {
    return estimateRequest({
      providerId: input.providerId,
      providerTransport: input.providerTransport,
      model: input.modelId,
      tools,
      messages: skills
        ? [{ role: "user", content: skills }, ...messages]
        : messages,
      skillPrefix: skills ? true : undefined,
      system: buildAgenticLoopSystemPrompt({
        tools,
        finalSynthesisOnly: false,
        planMode: input.mode === "plan",
        workspaceContext: buildAgenticLoopWorkspaceContext({
          repositoryContext: input.repositoryContext,
          prompt: input.prompt,
          continuation: workspaceHints?.continuation,
          workspaceBootstrap: workspaceHints?.workspaceBootstrap,
        }),
      }),
    });
  }

  function snapshot(
    estimate: ReturnType<typeof estimateRequest>,
    contextWindowLimit: number,
  ) {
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
    const tokensUsed = estimate.inputTokens;
    return ContextBudgetSnapshotSchema.parse({
      providerId: input.providerId ?? "unknown",
      modelId: input.runtimeModelId ?? input.modelId ?? "unknown",
      contextWindowLimit,
      systemTokens: estimate.systemTokens,
      conversationTokens: estimate.conversationTokens,
      toolDefinitionTokens: estimate.toolDefinitionTokens,
      attachmentTokens: estimate.attachmentTokens,
      // Workspace information is already in system. Only skills are
      // retained outside history by the local gateway.
      repositoryContextTokens: estimate.skillTokens,
      skillTokens: estimate.skillTokens,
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
  }

  const contextAssembly: ContextAssemblyPort = {
    assemble: async ({ toolResults, previousContext }) => {
      const transcript = await provider.readContextMessages(toolResults);
      const previous = previousContext?.metadata.compactedContext;
      const compactedContext = typeof previous === "string" ? previous : null;
      const contextWindowLimit = readPositiveInteger(
        input.metadata?.contextWindowTokens,
      );
      const metadata = JsonRecordSchema.parse({
        repositoryContext: input.repositoryContext ?? {},
        ...(compactedContext ? { compactedContext } : {}),
      });
      if (!contextWindowLimit) return { instructions: input.prompt, metadata };
      const messages = buildProviderContextMessages({
        messages: transcript,
        compactedContext,
      });
      return {
        instructions: input.prompt,
        metadata,
        budgetSnapshot: snapshot(measure(messages), contextWindowLimit),
      };
    },
  };

  const contextCompaction: ContextCompactionPort = {
    compact: async ({ context, turn, overflow, mode }) => {
      const taskContext = await provider.readTaskContextProjection();
      const previous = context.metadata.compactedContext;
      const current = buildProviderContextMessages({
        ...taskContext,
        compactedContext: typeof previous === "string" ? previous : null,
      });
      const tight =
        overflow ||
        (typeof previous === "string" && previous.startsWith("overflow:"));
      const compactedContext = compactionMarker(taskContext, tight);
      const compactedMessages = buildProviderContextMessages({
        ...taskContext,
        compactedContext,
      });
      // Compare the two views of this same transcript, even on overflow
      // without a configured window or with a prior measured usage snapshot.
      const before = measure(current);
      const candidate = measure(compactedMessages);
      const summary = summarizeConversationForCompaction(
        taskContext.messages,
        input.prompt,
        taskContext.activeTaskStartIndex,
      );
      if (candidate.inputTokens >= before.inputTokens) {
        // A manual request can checkpoint progress on an already compacted
        // transcript. Never replace the current input or retry on a no-op.
        if (mode === "manual" && typeof previous === "string") {
          return {
            unchanged: true,
            preservedContextReference: `context:${turn.id}:${previous}`,
            summary: `Kept current compaction. ${summary}`.slice(
              0,
              CONTEXT_COMPACTION_SUMMARY_MAX_CHARS,
            ),
          };
        }
        return null;
      }
      const compactedBudget = context.budgetSnapshot
        ? snapshot(candidate, context.budgetSnapshot.contextWindowLimit)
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
  return { contextAssembly, contextCompaction };
}

function readPositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}
