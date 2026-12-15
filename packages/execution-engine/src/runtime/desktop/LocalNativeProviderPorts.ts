import { selectLocalCapturedTools } from "./LocalCapturedExecution.js";
import type { LocalCapturedExecutionPorts } from "./LocalTurnExecutionCapability.js";
import { buildProviderContextMessages, summarizeConversationForCompaction } from "../engine/NativeProviderContextMessages.js";
import type { CoreMessage, CoreTool } from "ai";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import type { RuntimeKernelDependencies } from "@repo/runtime-kernel";
import type { RunInput } from "../types.js";
import type { ILLMGateway } from "../llm/types.js";
import {
  KernelAgenticProvider,
  type KernelAgenticProviderOptions,
  type NativeProviderToolTracker,
} from "../engine/KernelAgenticProvider.js";
import {
  createNativeContextAssembly,
  createNativeContextCompaction,
} from "../engine/NativeRuntimeContext.js";
import { resolveExecutionBudget } from "../engine/NativeProviderStepBudget.js";
import { getCodingCoreToolRegistry } from "../tools/CodingToolRegistry.js";
import { LOCAL_READ_ONLY_TOOL_IDS } from "./LocalReadOnlyExecutionService.js";

/** Adapts trusted local admission/history to the same provider/context owner used by the native runner. */
export function createLocalNativeProviderPorts(options: {
  readonly admission: TurnAdmission;
  readonly messages: CoreMessage[];
  readonly settledCallIds?: readonly string[];
  readonly skillContext?: string;
  readonly gateway: Pick<ILLMGateway, "generateText">;
  readonly signal: AbortSignal;
  readonly routing?: Pick<
    RunInput,
    "runtimeModelId" | "providerTransport" | "providerEndpoint"
  >;
  readonly metadata?: RunInput["metadata"];
  readonly repositoryContext?: RunInput["repositoryContext"];
  readonly budget?: KernelAgenticProviderOptions["budget"];
  readonly execution?: Pick<
    LocalCapturedExecutionPorts,
    "availableToolIds" | "backendCapabilities" | "tools"
  >;
}): Pick<
  RuntimeKernelDependencies,
  "provider" | "maxToolCalls" | "contextAssembly" | "contextCompaction"
> & {
  readonly toolTracker: NativeProviderToolTracker;
} {
  const { admission } = options;
  if (
    admission.userMessage.type !== "user_message" ||
    typeof admission.userMessage.content.text !== "string"
  ) {
    throw new Error("Native provider requires the admitted user prompt");
  }
  const input: RunInput = {
    agentType: "coding",
    mode: options.execution ? "build" : "plan",
    prompt: admission.userMessage.content.text,
    // The legacy gateway field carries the actual local Thread identity, never a fabricated hosted Session.
    sessionId: admission.run.threadId,
    providerId: admission.run.providerId,
    modelId: admission.run.modelId,
    ...options.routing,
    metadata: options.metadata,
    repositoryContext: options.repositoryContext,
  };
  if (options.execution && admission.run.mode !== "auto_edit") {
    throw new Error(
      "Captured tools require the runtime's mutating admission mode",
    );
  }
  const tools: Record<string, CoreTool> = options.execution
    ? { ...selectLocalCapturedTools(options.execution) }
    : {};
  if (!options.execution) {
    const registry = getCodingCoreToolRegistry();
    for (const id of LOCAL_READ_ONLY_TOOL_IDS) {
      const tool = registry[id];
      if (!tool) throw new Error("Registered local read tool is unavailable");
      tools[id] = tool;
    }
  }
  // Only the original user input is eligible for history and compaction.
  // Send the reference as user-level data, including on retries after compaction.
  const skills = options.skillContext;
  const gateway: Pick<ILLMGateway, "generateText"> = skills ? {
    generateText: request => options.gateway.generateText({
      ...request,
      messages: [{ role: "user", content: skills }, ...request.messages],
    }),
  } : options.gateway;
  const executionBudget = resolveExecutionBudget(
    options.metadata,
    options.execution ? "build" : "inspect",
  );
  const provider = new KernelAgenticProvider({
    runId: admission.run.id,
    conversationId: admission.run.threadId,
    agentType: input.agentType,
    input,
    messages: options.messages,
    settledCallIds: options.settledCallIds,
    tools,
    llmGateway: gateway,
    budget: options.budget,
    isRunCancelled: async () => options.signal.aborted,
    ...executionBudget,
  });
  return {
    provider,
    maxToolCalls: executionBudget.maxToolCalls,
    toolTracker: provider,
    contextAssembly: createNativeContextAssembly(
      input,
      provider.readContextMessages.bind(provider),
      tools,
      skills ? Math.ceil((skills.length + 16) / 4) : 0,
    ),
    contextCompaction: createNativeContextCompaction(
      input,
      provider.readContextMessages.bind(provider),
      provider.readTaskContextProjection.bind(provider),
    ),
  };
}

// The last message is always the newly admitted user request.
export function applyContextAction(messages: CoreMessage[], action: "clear" | "compact", prompt: string) {
  if (messages.length < 2) return messages;
  if (action === "clear") return messages.slice(-1);
  const activeTaskStartIndex = messages.length - 1;
  const compactedContext = summarizeConversationForCompaction(messages, prompt, activeTaskStartIndex);
  // Prior turns may already contain a summary. Replace it on re-compaction
  // and keep the excerpt at user authority.
  return buildProviderContextMessages({ messages, compactedContext, activeTaskStartIndex }).map(
    (message): CoreMessage => message.role === "system" ? { role: "user", content: message.content } : message,
  );
}
