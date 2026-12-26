import { isLocalChildTool } from "./LocalChildTools.js";
import { selectLocalCapturedTools } from "./LocalCapturedExecution.js";
import { commandReadiness } from "./LocalCommandEnvironment.js";
import type { LocalCapturedExecutionPorts } from "./LocalTurnExecutionCapability.js";
import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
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
import { createNativeContextPorts } from "../engine/NativeRuntimeContext.js";
import { resolveExecutionBudget } from "../engine/NativeProviderStepBudget.js";
import { planTools } from "../planner/PlanInspection.js";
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
  readonly childInspection?: boolean;
  readonly attachedSourcesOnly?: boolean;
  readonly childResultInference?: KernelAgenticProviderOptions["childResultInference"];
  readonly maxSteps?: number;
  readonly budget?: KernelAgenticProviderOptions["budget"];
  readonly execution?: Pick<
    LocalCapturedExecutionPorts,
    "availableToolIds" | "backendCapabilities" | "tools"
  >;
}): Pick<
  RuntimeKernelDependencies,
  "provider" | "maxToolCalls" | "contextAssembly" | "contextCompaction"
> & {
  readonly availableToolIds: readonly string[];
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
  if (options.childInspection && (admission.run.mode !== "plan" || options.execution ||
      options.childResultInference || options.skillContext || options.attachedSourcesOnly)) {
    throw new Error("Child inspection requires an isolated Plan provider");
  }
  const tools: Record<string, CoreTool> = options.execution
    ? { ...selectLocalCapturedTools(options.execution) }
    : {};
  const shell = tools.bash;
  if (shell && shell.type !== "provider-defined") {
    tools.bash = {
      ...shell,
      description: "Run a bounded Bash command with child processes in the approved workspace sandbox. Prefer this for Node and npm scripts. Use a relative cwd and at most 500 UTF-8 bytes per command.",
    };
  }
  const reads = options.execution ? tools : planTools();
  for (const id of LOCAL_READ_ONLY_TOOL_IDS) {
    if (options.childInspection && !isLocalChildTool(id)) continue;
    if (options.attachedSourcesOnly && id !== "read_file") continue;
    const tool = reads[id];
    if (!tool && options.execution) continue;
    if (!tool || tool.type === "provider-defined") throw new Error("Registered local read tool is unavailable");
    tools[id] = id === "grep"
      ? { ...tool, description: "Search for literal text in workspace files. Optional glob supports *, ? and ** segments." }
      : id === "glob"
        ? { ...tool, description: "Find workspace files using *, ? and ** path segments." }
        : tool;
  }
  const skills = options.skillContext;
  const executionBudget = resolveExecutionBudget(
    options.metadata,
    options.execution ? "build" : "inspect",
  );
  if (options.childResultInference?.schedule && !options.attachedSourcesOnly) {
    tools.subagent_spawn = {
      description: [
        "Optional. Only when the user or trusted project instructions explicitly request delegation, consider independent read-only investigations.",
        "Handle simple or sequential tasks directly. For code tasks, read relevant sources with read_file first.",
        "Children see only their assignment and eligible frozen source files already read by you (up to 8 files).",
        "Choose explore for evidence, review for risks or plan for options. Give each a short task title and self-contained instructions.",
        "Issue up to three calls in one batch. Reports return automatically. Only the parent may make changes.",
      ].join(" "),
      parameters: LocalSubagentAssignmentSchema,
    };
  }
  const maxToolCalls = options.childInspection
    ? Math.min(12, executionBudget.maxToolCalls)
    : executionBudget.maxToolCalls;
  const provider = new KernelAgenticProvider({
    runId: admission.run.id,
    conversationId: admission.run.threadId,
    agentType: input.agentType,
    input,
    messages: options.messages,
    settledCallIds: options.settledCallIds,
    tools,
    ...(tools.run_executable ? { workspaceReadiness: commandReadiness(Boolean(shell)) } : {}),
    llmGateway: options.gateway,
    skillContext: skills,
    // KernelAgenticProvider uses this flag to suppress implicit questions and delegation.
    attachedSourcesOnly: options.childInspection || options.attachedSourcesOnly,
    budget: options.budget,
    isRunCancelled: async () => options.signal.aborted,
    childResultInference: options.childResultInference,
    ...executionBudget,
    maxToolCalls,
    maxSteps: Math.min(options.maxSteps ?? executionBudget.maxSteps, executionBudget.maxSteps,
      options.childInspection ? 8 : Infinity),
  });
  return {
    provider,
    maxToolCalls,
    availableToolIds: Object.keys(provider.requestTools),
    toolTracker: provider,
    ...createNativeContextPorts(input, provider, skills),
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
