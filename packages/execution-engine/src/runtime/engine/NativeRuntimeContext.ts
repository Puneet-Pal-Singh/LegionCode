import type { CoreMessage } from "ai";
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
import type { KernelAgenticProvider } from "./KernelAgenticProvider.js";
import type { RunInput } from "../types.js";
import {
  buildProviderContextMessages,
  compactionMarker,
  summarizeConversationForCompaction,
} from "./NativeProviderContextMessages.js";

export function createNativeContextPorts(
  input: RunInput,
  provider: Pick<
    KernelAgenticProvider,
    "readContextMessages" | "readTaskContextProjection" | "outputBudget" |
    "requestTools" | "requestSystem"
  >,
  skills?: string,
  privateContext?: readonly { readonly content: string }[],
) {
  // A discovery can activate additional schemas during this same turn.
  // Keep one count per live selection, with no cross-turn request state.
  let countedTools: KernelAgenticProvider["requestTools"] | undefined;
  let prefix: ReturnType<typeof estimateRequest> | undefined;
  const route = {
    providerId: input.providerId,
    providerTransport: input.providerTransport,
    model: input.modelId,
  };
  function measure(messages: readonly CoreMessage[]) {
    const tools = provider.requestTools;
    if (!prefix || !countedTools ||
        Object.keys(tools).length !== Object.keys(countedTools).length ||
        Object.keys(tools).some(id => tools[id] !== countedTools?.[id])) {
      prefix = estimateRequest({
        ...route,
        tools,
        system: provider.requestSystem(tools, input.prompt),
        messages: skills ? [{ role: "user", content: skills }] : [],
        skillPrefix: skills ? true : undefined,
      });
      countedTools = tools;
    }
    // The provider reinserts private entries after compaction. Accounting is
    // additive per message, so count their live contents and transport framing
    // here without adding them to the transcript, summary or cached prefix.
    const history = estimateRequest({
      ...route,
      messages: privateContext?.length
        ? [...messages, ...privateContext.map(({ content }) => ({ role: "user" as const, content }))]
        : messages,
    });
    return {
      ...prefix,
      conversationTokens: history.conversationTokens,
      attachmentTokens: history.attachmentTokens,
      inputTokens: prefix.inputTokens + history.inputTokens,
    };
  }

  function snapshot(
    estimate: ReturnType<typeof estimateRequest>,
    contextWindowLimit: number,
  ) {
    const reservedOutputTokens = provider.outputBudget.maxOutputTokens;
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
      const contextWindowLimit = provider.outputBudget.contextWindow;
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
      const budget = context.budgetSnapshot?.effectiveInputBudget;
      const minimumGain = mode === "automatic" && !overflow && budget && before.inputTokens < budget
        ? Math.min(512, Math.ceil(budget * 0.005))
        : 1;
      if (before.inputTokens - candidate.inputTokens < minimumGain) {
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
