import { isPrivateWorkerHistory } from "../engine/WorkerHistory.js";
import { isLocalChildTool } from "./LocalChildTools.js";
import { selectLocalCapturedTools } from "./LocalCapturedExecution.js";
import { commandReadiness } from "./LocalCommandEnvironment.js";
import type { LocalCapturedExecutionPorts } from "./LocalTurnExecutionCapability.js";
import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
import { buildProviderContextMessages, summarizeConversationForCompaction } from "../engine/NativeProviderContextMessages.js";
import type { CoreMessage, CoreTool } from "ai";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import { RuntimeKernelError, type RuntimeKernelDependencies } from "@repo/runtime-kernel";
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

class ChildInspectionProvider extends KernelAgenticProvider {
  override async generateNext(input: Parameters<KernelAgenticProvider["generateNext"]>[0]) {
    const step = await super.generateNext(input);
    // Plan recovery only accepts inspection tool starts. Reject unsolicited
    // operations (including questions) before the kernel opens an item, but
    // account for the provider response even when it cannot be dispatched.
    if (step.kind === "tool_call" && (step.userInput || (step.content.toolName !== "spawn_agents" && step.content.toolName !== "spawn_agent" && !isLocalChildTool(step.content.toolName)))) {
      if (step.usage) await input.onIntermediateUsage?.(step.usage);
      throw new RuntimeKernelError("tool_policy_denied", "Tool unavailable for local child inspection");
    }
    return step;
  }
}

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
  readonly workerLimit?: string;
  readonly childChannel?: KernelAgenticProviderOptions["childChannel"];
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
      options.childResultInference || options.skillContext)) {
    throw new Error("Child inspection requires an isolated Plan provider");
  }
  if (options.childChannel && !options.childInspection) throw new Error("Only a child may receive parent updates");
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
    const tool = reads[id];
    if (!tool && options.execution) continue;
    if (!tool || tool.type === "provider-defined") throw new Error("Registered local read tool is unavailable");
    if (options.childInspection && id === "read_file") {
      tools[id] = { ...tool, description: "Read a numbered source window. Continue with nextOffset and any nextByteColumn as byteColumn." };
      continue;
    }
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
  if (options.childResultInference?.schedule) {
    tools.subagent_spawn = {
      description: [
        !options.childInspection && !options.childChannel && input.metadata?.proactiveDelegation === true
          ? "Proactive delegation is enabled. Assign independent work only when it materially helps. Respect requests to work alone or limit workers."
          : "Assign independent work only when the user or trusted project instructions explicitly request delegation.",
        "Handle simple or sequential tasks directly. Give children self-contained tasks without secrets.",
        "Workers inherit this model and reasoning effort. Only the same model and supported reasoning_effort values are accepted.",
        !options.childInspection && !options.childChannel && input.metadata?.shareParentHistory === true
          ? "Default to fresh context. Request history only for a new worker that needs limited authorized excerpts of recent user messages. Respect requests to keep history private."
          : "Use fresh context only. Delegation does not authorize sharing parent history.",
        "Children independently list, glob and read authorized workspace sources. No prior parent read is required.",
        "Choose explore for evidence, review for risks or plan for options. Give each a short task title.",
        "Start uniquely named workers within the remaining turn budget. Continue independent work and use wait_agent for reports. Build workers may request approved exact edits to their owned_paths.",
      ].join(" "),
      parameters: LocalSubagentAssignmentSchema.omit({ verification: true }),
    };
  }
  // A follow-up uses the unspent lifetime allowance, still bounded by the
  // admitted turn. WorkerBudget charges nested work and provider attempts.
  const remaining = options.childChannel?.budget.remaining;
  const maxToolCalls = Math.min(remaining?.tools ?? Infinity, executionBudget.maxToolCalls);
  // The supervisor supplies only the assignment, optionally preceded by
  // authorized history on a new child. Keep the latter out of compaction,
  // transcript snapshots and continuation history. Only provider I/O restores it.
  let messages = options.messages;
  if (options.childInspection && messages.length > 1) {
    const [context, assignment] = messages;
    const channel = options.childChannel;
    if (!channel || channel.history || channel.privateContext.length || messages.length !== 2 ||
        context?.role !== "user" || !isPrivateWorkerHistory(context.content) || assignment?.role !== "user") {
      throw new Error("Invalid private worker context");
    }
    channel.privateContext.push({ before: 0, content: context.content });
    messages = [assignment];
  }
  const Provider = options.childInspection ? ChildInspectionProvider : KernelAgenticProvider;
  const provider = new Provider({
    localChildren: !options.childInspection,
    runId: admission.run.id,
    conversationId: admission.run.threadId,
    agentType: input.agentType,
    input,
    childChannel: options.childChannel,
    messages: [...(options.childChannel?.history ?? []), ...messages],
    settledCallIds: options.settledCallIds,
    tools,
    workspaceReadiness: [
      tools.run_executable && commandReadiness(Boolean(shell)),
      options.workerLimit && "If asked for local workers, explain this before proceeding. " + options.workerLimit +
        " Do not switch providers, accounts or destinations without permission.",
      tools.subagent_spawn && "Local children can also discover and read eligible sources you have never opened. Never copy parent history into task descriptions.",
    ].filter(Boolean).join("\n") || undefined,
    llmGateway: options.gateway,
    skillContext: skills,
    // KernelAgenticProvider uses this flag to suppress implicit questions and delegation.
    attachedSourcesOnly: options.childInspection,
    budget: options.budget,
    isRunCancelled: async () => options.signal.aborted,
    childResultInference: options.childResultInference,
    ...executionBudget,
    maxToolCalls,
    maxSteps: Math.min(options.maxSteps ?? executionBudget.maxSteps, executionBudget.maxSteps,
      remaining?.steps ?? Infinity),
  });
  return {
    provider,
    maxToolCalls,
    availableToolIds: Object.keys(provider.requestTools),
    toolTracker: provider,
    ...createNativeContextPorts(input, provider, skills, options.childChannel?.privateContext),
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
