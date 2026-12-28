import { nativeAgentTool, parseAgentTasks } from "../tools/NativeAgentTool.js";
import { estimateAgentBatch, runNativeAgentBatch } from "./NativeAgentBatch.js";
import { chatAccess, chatForm } from "../tools/ChatExchange.js";
import { cloudProposalTool, parseCloudProposal, nativeQuestionTool, parseNativeQuestions } from "../tools/NativeQuestionTool.js";
import type { CoreMessage, CoreTool } from "ai";
import {
  toPublicProtocolError,
  HostedSessionParamsSchema,
  ItemIdSchema,
  RunAttemptIdSchema,
  RunIdSchema,
  ThreadIdSchema,
  TurnIdSchema,
  ToolCallBatchIdSchema,
  ToolCallItemContentSchema,
  UsageCostSnapshotSchema,
  type ToolCallItemContent,
  type UsageCostSnapshot,
  projectVisibleTranscriptText,
} from "@repo/platform-protocol";
import { RuntimeKernelError } from "@repo/runtime-kernel";
import type {
  ProviderCallInput,
  ProviderPort,
  ProviderStep,
  AcceptedThreadInput,
  ToolResult,
} from "@repo/runtime-kernel";
import { ReasoningEffortSchema, RUN_WORKFLOW_STEPS } from "@repo/shared-types";
import { isMutatingCodingToolId } from "../tools/CodingToolRegistry.js";
import type {
  AgenticLoopToolLifecycleEvent,
  RunInput,
  TaskResult,
} from "../types.js";
import type { Run } from "../run/index.js";
import type { RunEventRecorder } from "../events/index.js";
import { UsageSettlementError } from "../llm/ProviderUsageErrors.js";
import type {
  ILLMGateway,
  LLMCallContext,
  LLMTextRequest,
  LLMTextResponse,
  NativeDispatchScope,
} from "../llm/types.js";
import {
  BudgetExceededError,
  SessionBudgetExceededError,
  type IBudgetManager,
} from "../cost/index.js";
import {
  buildAgenticLoopSystemPrompt,
  buildAssistantMessage,
  buildToolResultMessage,
  type AgenticLoopToolCall,
  type AgenticLoopToolResult,
  type StopReason,
} from "./AgenticLoop.js";
import { shouldRetryNativeFinalOnlyResponse } from "./NativeProviderFinalRecoveryPolicy.js";
import { buildNativeProviderMessages } from "./NativeProviderFinalRecoveryMessages.js";
import {
  ExecutionBudgetTracker,
  reachedModelOutputLimit,
  resolveNativeOutputBudget,
} from "./NativeProviderStepBudget.js";
import { generateNativeProviderFinalRecovery } from "./NativeProviderFinalRecovery.js";
import { buildAgenticLoopWorkspaceContext } from "./RunContinuationContext.js";
import { formatRuntimeDiagnosticLogLine } from "../lib/RuntimeDiagnosticLog.js";
import { RuntimeKernelProviderTranscript } from "./RuntimeKernelProviderTranscript.js";
import { ProviderToolCallIdentityMap } from "./ProviderToolCallIdentityMap.js";
import { buildProviderContextMessages } from "./NativeProviderContextMessages.js";
import { runWithProviderRequestRecovery } from "./NativeProviderRequestRecovery.js";
import {
  buildProviderRecoveryIdempotencyKey,
  buildProviderRecoveryProgress,
} from "./NativeProviderRecoveryProgress.js";
import { resolveModelCommentary } from "./NativeProviderCommentary.js";
import { projectTaskContext } from "./TaskContextProjection.js";
import { NativeTurnInputBuffer } from "./NativeTurnInput.js";
import { toProtocolId } from "./NativeProtocolIdentity.js";
import {
  assertNativeRunNotCancelled,
  assertSignalNotAborted,
  runWithNativeCancellationPolling,
} from "./NativeRunCancellation.js";

type NativeProviderCallContext = {
  runId: string;
  turnId: string;
  sessionId: string;
  agentType: string;
  phase: "task" | "synthesis";
  idempotencyKey: string;
};

function readContextString(
  metadata: Record<string, unknown>,
  key: string,
): string | null {
  const value = metadata[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function readContextRecord(
  metadata: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const value = metadata[key];
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toUsageSnapshot(
  usage: LLMTextResponse["usage"],
  input: ProviderCallInput,
  cumulative: { cumulativeTokens: number; cumulativeCost: number | null },
): UsageCostSnapshot {
  return UsageCostSnapshotSchema.parse({
    providerId: usage.provider || input.run.providerId,
    modelId: usage.model || input.run.modelId,
    inputTokens: usage.promptTokens,
    outputTokens: usage.completionTokens,
    ...(usage.reportedSide ? { reportedSide: usage.reportedSide } : {}),
    cachedInputTokens: usage.cachedInputTokens ?? null,
    cacheWriteTokens: usage.cacheWriteTokens ?? null,
    ...(usage.requestEstimate ? { requestEstimate: usage.requestEstimate } : {}),
    reasoningTokens: usage.reasoningTokens ?? null,
    totalTokens: usage.totalTokens,
    currentTurnCost: usage.cost ?? null,
    cumulativeThreadTokens: cumulative.cumulativeTokens,
    cumulativeThreadCost: cumulative.cumulativeCost,
    currency: "USD",
    measurementSource: usage.measurementSource ?? "provider",
  });
}

export interface NativeModelStepProgress {
  readonly turnId: ProviderCallInput["turn"]["id"];
  readonly step: number;
  readonly requiresMutation: boolean;
}

// A copied context or a matching key cannot claim native attribution.
const nativeDispatches = new WeakMap<LLMCallContext, NativeDispatchScope>();

export function readNativeDispatch(context: LLMCallContext): NativeDispatchScope | undefined {
  return nativeDispatches.get(context);
}

export class KernelAgenticProvider implements ProviderPort {
  readonly outputBudget: ReturnType<typeof resolveNativeOutputBudget>;
  private readonly messages: CoreMessage[];
  private readonly activeTaskStartIndex: number;
  private readonly threadInputBuffer = new NativeTurnInputBuffer();
  private readonly pendingToolCalls: AgenticLoopToolCall[] = [];
  private pendingToolCallBatchId:
    | import("@repo/platform-protocol").ToolCallBatchId
    | null = null;
  private readonly settledDispatches = new Set<string>();
  private cumulativeTokens = 0;
  private cumulativeCost: number | null = 0;
  private pendingCommentary: string | null = null;
  private pendingReasoningSummary: LLMTextResponse["reasoningSummary"] =
    undefined;
  private readonly currentBatchResults: AgenticLoopToolResult[] = [];
  private readonly toolNamesByCallId = new Map<string, string>();
  private readonly providerToolCallIdentities =
    new ProviderToolCallIdentityMap();
  private readonly lastToolArgsByName = new Map<
    string,
    Record<string, unknown>
  >();
  private consumedToolResults = 0;
  private stepsExecuted = 0;
  // Context recovery can submit a different request for the same model step.
  // Allocate once per dispatch, before transport retries derive their own keys.
  #dispatchSequence = 0;
  private delegated = false;
  private recoveryAttempt = 0;
  private readonly execution: ExecutionBudgetTracker;
  private limit?: RuntimeKernelError;
  private toolExecutionCount = 0;
  private failedToolCount = 0;
  private completedMutatingToolCount = 0;
  private completedReadOnlyToolCount = 0;
  private stopReason: StopReason = "llm_stop";
  private readonly toolLifecycle: AgenticLoopToolLifecycleEvent[] = [];
  private readonly transcript = new RuntimeKernelProviderTranscript();
  private readonly chat: ReturnType<typeof chatAccess>;
  private readonly requiresMutation: boolean;

  constructor(
    private readonly options: {
      localChildren?: boolean;
      runId: string;
      conversationId: string;
      agentType: string;
      workspaceHints?: Pick<
        Run["metadata"],
        "continuation" | "workspaceBootstrap"
      >;
      input: Pick<
        RunInput,
        | "mode"
        | "modelId"
        | "providerId"
        | "runtimeModelId"
        | "providerTransport"
        | "providerEndpoint"
        | "repositoryContext"
        | "metadata"
      >;
      messages: CoreMessage[];
      /** Host-derived capability facts, never model or repository input. */
      workspaceReadiness?: string;
      skillContext?: string;
      tools: Record<string, CoreTool>;
      llmGateway: Pick<ILLMGateway, "generateText">;
      budget?: Pick<IBudgetManager, "isOverBudget"> &
        Partial<Pick<IBudgetManager, "isOverSessionBudget" | "checkBudget" | "checkSessionBudget">>;
      legacyObserver?: Pick<
        RunEventRecorder,
        "recordRunProgress" | "recordMessageEmitted" | "recordToolRequested"
      >;
      modelStepObserver?: {
        started(progress: NativeModelStepProgress): Promise<void>;
        completed(progress: NativeModelStepProgress): Promise<void>;
      };
      isRunCancelled: () => Promise<boolean>;
      maxSteps: number;
      maxToolCalls: number;
      rootPromptId?: string;
      settledCallIds?: readonly string[];
    },
  ) {
    const taskContext = projectTaskContext({
      messages: options.messages,
      ...(options.rootPromptId ? { rootPromptId: options.rootPromptId } : {}),
    });
    const settled = new Set(options.settledCallIds);
    // Hosted continuations restore the active task's typed tool transcript.
    for (const message of taskContext.activeTask) {
      if (message.role !== "tool") continue;
      for (const part of message.content) {
        if (part.type === "tool-result") {
          settled.add(toProtocolId("toolcall", part.toolCallId));
        }
      }
    }
    this.execution = new ExecutionBudgetTracker(options, settled);
    this.outputBudget = resolveNativeOutputBudget(options.input, options.maxToolCalls > 0);
    this.messages = [...taskContext.messages];
    this.activeTaskStartIndex = taskContext.activeTaskStartIndex;
    this.chat = chatAccess(taskContext.activeTask, options.input.mode === "build", options.localChildren);
    this.requiresMutation = false;
  }

  async readContextMessages(
    toolResults?: readonly ToolResult[],
  ): Promise<readonly CoreMessage[]> {
    if (toolResults) await this.collectNewToolResults(toolResults);
    return [...this.messages];
  }

  async readTaskContextProjection(): Promise<{
    readonly messages: readonly CoreMessage[];
    readonly activeTaskStartIndex: number;
  }> {
    const projection = projectTaskContext({
      messages: this.messages,
      activeTaskStartIndex: this.activeTaskStartIndex,
    });
    return {
      messages: projection.messages,
      activeTaskStartIndex: projection.activeTaskStartIndex,
    };
  }

  enqueueThreadInput(input: AcceptedThreadInput): void {
    this.threadInputBuffer.enqueue(input);
  }

  hasQueuedToolCalls(): boolean {
    return this.pendingToolCalls.length > 0;
  }

  queuedFileReadPath(): string | undefined {
    const next = this.pendingToolCalls[0];
    if (next?.toolName !== "read_file" || typeof next.args.path !== "string") return;
    return next.args.path;
  }

  hasPendingThreadInputs(): boolean {
    return this.threadInputBuffer.hasPending();
  }

  async flushThreadInputs(): Promise<boolean> {
    if (this.pendingToolCalls.length > 0) return false;
    return this.threadInputBuffer.flush((messages) =>
      this.messages.push(...messages),
    );
  }

  private async acknowledgeStagedThreadInputs(
    input: ProviderCallInput,
  ): Promise<void> {
    await this.threadInputBuffer.acknowledge(
      this.stepsExecuted + 1,
      input.onThreadInputsApplied,
    );
  }

  chatRequest(name: string, args: unknown) {
    if (this.options.maxToolCalls === 0) return;
    return chatForm(this.chat, name, args);
  }

  private get launchOnly() {
    return !!this.chat.tools.start_child_chats && !this.chat.tools.wait_for_chat;
  }

  get requestTools(): Readonly<Record<string, CoreTool>> {
    if (this.options.maxToolCalls === 0) return {};
    // A dispatch-only parent has no workspace assignment. Once launch has
    // been attempted (including uncertain delivery), only synthesis remains.
    if (this.launchOnly) return this.lastToolArgsByName.has("start_child_chats") ? {} : this.chat.tools;
    const tools: Record<string, CoreTool> = {
      ...this.options.tools,
      request_user_input: nativeQuestionTool,
      ...this.chat.tools,
      ...(!this.chat.tools.start_child_chats && this.options.input.mode === "build" ? { propose_cloud_work: cloudProposalTool } : {}),
      ...(!this.chat.tools.start_child_chats && !this.delegated && this.execution.canRequestModel(this.stepsExecuted + 2)
        ? { spawn_agents: nativeAgentTool } : {}),
    };
    // Keep equivalent selections byte-stable across discovery order changes.
    return Object.fromEntries(Object.keys(tools).sort().map(key => [key, tools[key]!]));
  }

  requestSystem(
    tools: Readonly<Record<string, CoreTool>>,
    prompt: string,
    repositoryContext = this.options.input.repositoryContext,
  ): string {
    if (this.launchOnly && this.lastToolArgsByName.has("start_child_chats")) {
      return buildAgenticLoopSystemPrompt({ finalSynthesisOnly: true, tools: {} }) +
        "\nReport confirmed and unconfirmed launches briefly. The app attaches chat links automatically.";
    }
    const workspace = buildAgenticLoopWorkspaceContext({
      repositoryContext,
      prompt,
      continuation: this.options.workspaceHints?.continuation,
      workspaceBootstrap: this.options.workspaceHints?.workspaceBootstrap,
    });
    return buildAgenticLoopSystemPrompt({
      workspaceContext: [
        this.options.workspaceReadiness,
        workspace,
      ].filter(Boolean).join("\n"),
      finalSynthesisOnly: false,
      planMode: this.options.input.mode === "plan",
      tools,
    });
  }

  private stopAtLimit(
    code:
      | "model_output_limit_exceeded"
      | "model_step_limit_exceeded"
      | "tool_loop_limit_exceeded"
      | "cost_limit_exceeded",
  ): never {
    this.stopReason =
      code === "model_step_limit_exceeded"
        ? "max_steps_reached"
        : code === "cost_limit_exceeded"
          ? "budget_exceeded"
          : code;
    this.limit = new RuntimeKernelError(
      code,
      toPublicProtocolError({ code }).message,
    );
    throw this.limit;
  }

  private async checkCost(): Promise<void> {
    const { budget, runId, conversationId } = this.options;
    if (
      (await budget?.isOverBudget(runId)) ||
      (await budget?.isOverSessionBudget?.(conversationId))
    ) {
      this.stopAtLimit("cost_limit_exceeded");
    }
  }

  private modelRoute() {
    const { input } = this.options;
    return {
      model: input.modelId,
      providerId: input.providerId,
      runtimeModelId: input.runtimeModelId,
      providerTransport: input.providerTransport,
      providerEndpoint: input.providerEndpoint,
      requestReasoningSummary: this.outputBudget.requestReasoningSummary,
      reasoningEffort: parseReasoningEffort(input.metadata?.reasoningEffort),
    };
  }

  async spawnAgents(
    input: ProviderCallInput,
    call: ToolCallItemContent,
    observe: Parameters<NonNullable<ProviderPort["spawnAgents"]>>[2],
  ): Promise<ToolResult["output"]> {
    if (!this.options.maxToolCalls || this.delegated || call.toolName !== "spawn_agents") {
      throw new RuntimeKernelError("tool_policy_denied", "Native delegation is unavailable.");
    }
    const tasks = parseAgentTasks(call.input);
    this.delegated = true;
    // Reserve all child steps atomically and leave a response for parent synthesis.
    if (!this.execution.canRequestModel(this.stepsExecuted + tasks.length)) {
      return { error: "Insufficient model steps for this batch. Synthesize without delegation." };
    }
    const { runId, conversationId, agentType, isRunCancelled } = this.options;
    await this.checkCost();
    const { budget } = this.options;
    const context = { runId, sessionId: conversationId, turnId: input.turn.id, agentType, phase: "task" as const };
    if (budget?.checkBudget || budget?.checkSessionBudget) {
      const tools = this.requestTools;
      const estimate = estimateAgentBatch(tasks, {
        ...this.modelRoute(),
        context,
        model: this.options.input.modelId ?? input.run.modelId,
        providerId: this.options.input.providerId ?? input.run.providerId,
        system: this.requestSystem(tools, input.context.instructions),
        messages: buildProviderContextMessages({
          messages: this.messages,
          compactedContext: readContextString(input.context.metadata, "compactedContext"),
          activeTaskStartIndex: this.activeTaskStartIndex,
        }),
        tools,
        maxOutputTokens: this.outputBudget.maxOutputTokens,
      });
      if ((await budget.checkBudget?.(runId, estimate))?.allowed === false ||
          (await budget.checkSessionBudget?.(conversationId, estimate))?.allowed === false) {
        return { error: "Insufficient budget for this batch. Synthesize without delegation." };
      }
    }
    await assertNativeRunNotCancelled(isRunCancelled);
    assertSignalNotAborted(input.signal);
    this.stepsExecuted += tasks.length;
    this.recordToolStarted(call);
    try {
      const reports = await runNativeAgentBatch({
        tasks,
        attempt: input.runAttemptId,
        callId: call.toolCallId,
        gateway: {
          generateText: async request => {
            const dispatchSequence = ++this.#dispatchSequence;
            const context = Object.freeze({ ...request.context });
            nativeDispatches.set(context, Object.freeze({
              threadId: input.turn.threadId, turnId: input.turn.id, runAttemptId: input.runAttemptId,
              dispatchSequence, retryCount: 0,
            }));
            const result = await this.receiveAttempt(input, { ...request, context });
            if ("error" in result) throw new UsageSettlementError(result.error);
            return result.response;
          },
        },
        route: {
          ...this.modelRoute(),
          context,
        },
        maxOutputTokens: this.outputBudget.maxOutputTokens,
        signal: input.signal,
        isRunCancelled,
        observe,
      });
      this.recordToolCompleted(call, {
        taskId: call.toolCallId, status: "DONE", completedAt: new Date(),
      });
      return { reports };
    } catch (error) {
      this.recordToolFailed(call, "Native delegation stopped.", true);
      if (error instanceof BudgetExceededError || error instanceof SessionBudgetExceededError)
        this.stopAtLimit("cost_limit_exceeded");
      throw error;
    }
  }

  async generateNext(input: ProviderCallInput): Promise<ProviderStep> {
    assertSignalNotAborted(input.signal);
    const sessionId = this.options.conversationId;
    const runId = RunIdSchema.parse(input.run.id);
    const threadId = ThreadIdSchema.parse(input.run.threadId);
    const turnId = TurnIdSchema.parse(input.turn.id);
    const runAttemptId = RunAttemptIdSchema.parse(input.runAttemptId);
    if (runId !== this.options.runId || input.turn.runId !== runId ||
        input.turn.threadId !== threadId ||
        (sessionId !== threadId && !HostedSessionParamsSchema.safeParse({ sessionId }).success)) {
      throw new Error("Native provider identity mismatch");
    }
    await assertNativeRunNotCancelled(this.options.isRunCancelled);
    if (this.limit) throw this.limit;
    await this.collectNewToolResults(input.toolResults);
    await this.checkCost();
    const queued = this.shiftQueuedToolCall();
    if (queued) return queued;
    const stagedInputs = await this.flushThreadInputs();
    const providerContext = stagedInputs
      ? ((await input.refreshContext?.()) ?? input.context)
      : input.context;
    await assertNativeRunNotCancelled(this.options.isRunCancelled);
    let finishReason: LLMTextResponse["finishReason"];
    let responseParts: LLMTextResponse["parts"];
    let responseUsage: LLMTextResponse["usage"];
    let responseReasoningSummary: LLMTextResponse["reasoningSummary"];
    let toolCalls: AgenticLoopToolCall[];
    let visibleText: string;

    do {
      if (!this.execution.canRequestModel(this.stepsExecuted)) {
        this.stopAtLimit("model_step_limit_exceeded");
      }
      if (this.recoveryAttempt) {
        assertSignalNotAborted(input.signal);
        await this.checkCost();
      }
      await this.recordModelStepStarted(input);
      const finalRecovery = this.recoveryAttempt > 0;
      // A staged steering input isn't canonical until provider acknowledgement.
      const onVisibleDelta = this.threadInputBuffer.hasStaged() ? undefined : input.onVisibleDelta;
      const dispatchSequence = ++this.#dispatchSequence;
      const context = {
        runId,
        turnId,
        dispatch: { threadId, turnId, runAttemptId, dispatchSequence },
        sessionId,
        agentType: this.options.agentType,
        phase: finalRecovery ? ("synthesis" as const) : ("task" as const),
        idempotencyKey: [
          "runtime-kernel-native", runId, "turn", turnId,
          "attempt", runAttemptId, "dispatch", dispatchSequence,
        ].join(":"),
      };
      const contextMessages = buildProviderContextMessages({
        messages: this.messages,
        compactedContext: readContextString(
          providerContext.metadata,
          "compactedContext",
        ),
        activeTaskStartIndex: this.activeTaskStartIndex,
      });
      const messages = buildNativeProviderMessages(
        contextMessages,
        this.recoveryAttempt,
      );

      // Keep skill references out of history, compaction and isolated child calls.
      const skills = this.options.skillContext;
      if (skills) messages.unshift({ role: "user", content: skills });

      const tools = finalRecovery ? {} : this.requestTools;
      if (finalRecovery) {
        const response = await this.#requestWithProviderRecovery(
          input,
          context,
          (attemptContext) => ({
            context: attemptContext,
            maxOutputTokens: this.outputBudget.maxOutputTokens,
            onVisibleDelta,
            messages,
            skillPrefix: skills ? true : undefined,
            system: buildAgenticLoopSystemPrompt({
              finalSynthesisOnly: true,
              tools: {},
            }),
            model: this.options.input.modelId,
            providerId: this.options.input.providerId,
            runtimeModelId: this.options.input.runtimeModelId,
            providerTransport: this.options.input.providerTransport,
            providerEndpoint: this.options.input.providerEndpoint,
            temperature: 0,
            signal: input.signal,
          }),
        );
        finishReason = response.finishReason;
        responseUsage = response.usage;
        responseReasoningSummary = response.reasoningSummary;
        responseParts = response.parts ?? [];
        toolCalls = response.toolCalls ?? [];
      } else {
        const response = await this.#requestWithProviderRecovery(
          input,
          context,
          (attemptContext) => ({
            context: attemptContext,
            maxOutputTokens: this.outputBudget.maxOutputTokens,
            onVisibleDelta,
            messages,
            skillPrefix: skills ? true : undefined,
            system: this.requestSystem(
              tools,
              providerContext.instructions,
              readContextRecord(providerContext.metadata, "repositoryContext") ?? undefined,
            ),
            tools: Object.keys(tools).length ? tools : undefined,
            ...this.modelRoute(),
            temperature: 0.2,
            signal: input.signal,
          }),
        );
        finishReason = response.finishReason;
        responseUsage = response.usage;
        responseReasoningSummary = response.reasoningSummary;
        toolCalls = this.repairToolCalls(response.toolCalls ?? []);
        responseParts = response.parts ?? [];
      }
      const batches = toolCalls.filter(call => call.toolName === "spawn_agents");
      const invalidLaunch = this.launchOnly && (toolCalls.length > 1 ||
        toolCalls.some(call => call.toolName !== "start_child_chats" || !tools.start_child_chats));
      if (invalidLaunch || batches.length > 1 || (batches.length && !tools.spawn_agents)) {
        // The dispatch receipt was settled before validating the tool batch.
        await assertNativeRunNotCancelled(this.options.isRunCancelled);
        assertSignalNotAborted(input.signal);
        throw new RuntimeKernelError("invalid_tool_input", invalidLaunch
          ? "Only one launch is permitted for this request."
          : "Only one available delegation batch is permitted.");
      }
      // A request promise can reject during credential resolution, before dispatch.
      // Publish once, outside provider recovery, only after a successful response.
      await this.acknowledgeStagedThreadInputs(input);
      await assertNativeRunNotCancelled(this.options.isRunCancelled);
      assertSignalNotAborted(input.signal);
      this.stepsExecuted += 1;
      await this.recordModelStepCompleted(input, finishReason, responseUsage);
      if (reachedModelOutputLimit(finishReason)) {
        await input.discardPreview?.();
        this.stopAtLimit("model_output_limit_exceeded");
      }
      if (finalRecovery && toolCalls.length) {
        throw new RuntimeKernelError(
          "model_final_missing",
          "The model requested tools during tool-free final recovery.",
        );
      }
      visibleText = projectVisibleTranscriptText(responseParts);

      if (
        shouldRetryNativeFinalOnlyResponse({
          recoveryAttemptCount: this.recoveryAttempt,
          toolCallCount: toolCalls.length,
          responseParts,
        })
      ) {
        await input.discardPreview?.();
        this.recoveryAttempt += 1;
        continue;
      }

      if (finalRecovery && !visibleText.trim()) {
        throw new RuntimeKernelError(
          "model_final_missing",
          "The model returned no visible answer during final recovery.",
        );
      }

      // A new request after successful recovery can apply queued user input.
      this.recoveryAttempt = 0;
      break;
    } while (true);

    this.messages.push(buildAssistantMessage(visibleText, toolCalls));
    if (toolCalls.length === 0) {
      const terminal = this.transcript.complete(responseParts);
      this.stopReason = "llm_stop";
      return {
        kind: "complete",
        itemId: ItemIdSchema.parse(
          toProtocolId("itm", `${input.run.id}-final`),
        ),
        output: terminal.text,
        ...(responseReasoningSummary
          ? { reasoning: responseReasoningSummary }
          : {}),
      };
    }
    await this.checkCost();
    const admission = this.execution.admitBatch(
      toolCalls.map((call) => toProtocolId("toolcall", call.id)),
    );
    if (admission === "limit") this.stopAtLimit("tool_loop_limit_exceeded");
    if (admission === "duplicate") {
      throw new RuntimeKernelError(
        "invalid_tool_input",
        "Repeated tool call identity",
      );
    }
    const commentary = resolveModelCommentary(visibleText);
    if (commentary) {
      await this.options.legacyObserver?.recordMessageEmitted(
        "assistant",
        commentary,
        undefined,
        { phase: "commentary", status: "completed" },
      );
    }
    for (const toolCall of toolCalls) {
      const protocolToolCallId = toProtocolId("toolcall", toolCall.id);
      this.toolNamesByCallId.set(protocolToolCallId, toolCall.toolName);
      this.lastToolArgsByName.set(toolCall.toolName, { ...toolCall.args });
      await this.options.legacyObserver?.recordToolRequested({
        id: protocolToolCallId,
        type: toolCall.toolName,
        input: toolCall.args,
      });
    }
    this.pendingToolCalls.push(...toolCalls);
    this.pendingToolCallBatchId = ToolCallBatchIdSchema.parse(
      toProtocolId("batch", `${this.options.runId}-${this.stepsExecuted}`),
    );
    this.pendingCommentary = commentary;
    this.pendingReasoningSummary = responseReasoningSummary;
    return this.shiftQueuedToolCallOrThrow();
  }

  recordToolStarted(toolCall: ToolCallItemContent): void {
    this.toolExecutionCount += 1;
    this.toolLifecycle.push({
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.toolName,
      status: "started",
      mutating: isMutatingCodingToolId(toolCall.toolName),
      recordedAt: new Date().toISOString(),
    });
  }

  recordToolCompleted(toolCall: ToolCallItemContent, result: TaskResult): void {
    if (isMutatingCodingToolId(toolCall.toolName)) {
      this.completedMutatingToolCount += 1;
    } else {
      this.completedReadOnlyToolCount += 1;
    }
    this.toolLifecycle.push({
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.toolName,
      status: "completed",
      mutating: isMutatingCodingToolId(toolCall.toolName),
      recordedAt: new Date().toISOString(),
      detail: result.output?.content,
    });
  }

  recordToolFailed(
    toolCall: ToolCallItemContent,
    error: string,
    terminal: boolean,
  ): void {
    this.failedToolCount += 1;
    if (terminal) {
      this.stopReason = "tool_error";
    }
    this.toolLifecycle.push({
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.toolName,
      status: "failed",
      mutating: isMutatingCodingToolId(toolCall.toolName),
      recordedAt: new Date().toISOString(),
      detail: error,
    });
  }

  recordTerminalError(error: unknown): void {
    if (this.limit) return;
    if (
      error instanceof RuntimeKernelError &&
      (error.code === "model_final_missing" || error.code === "provider_failed")
    ) {
      this.stopReason = error.code;
      return;
    }
    this.failedToolCount += 1;
    this.stopReason = "tool_error";
    const detail =
      error instanceof Error ? error.message : "Runtime execution failed.";
    this.toolLifecycle.push({
      toolCallId: "toolcall_runtime_kernel_terminal",
      toolName: "runtime_kernel",
      status: "failed",
      mutating: false,
      recordedAt: new Date().toISOString(),
      detail,
    });
  }

  recordCancelled(): void {
    this.stopReason = "cancelled";
  }

  buildResult() {
    return {
      stopReason: this.stopReason,
      executionBudget: this.execution.snapshot(),
      messages: [...this.messages],
      toolExecutionCount: this.toolExecutionCount,
      failedToolCount: this.failedToolCount,
      stepsExecuted: this.stepsExecuted,
      requiresMutation: this.requiresMutation,
      completedMutatingToolCount: this.completedMutatingToolCount,
      completedReadOnlyToolCount: this.completedReadOnlyToolCount,
      toolLifecycle: [...this.toolLifecycle],
      finalTranscriptParts: this.transcript.readFinalParts(),
    };
  }

  private async recordModelStepStarted(
    input: ProviderCallInput,
  ): Promise<void> {
    await this.options.modelStepObserver?.started({
      turnId: input.turn.id,
      step: this.stepsExecuted + 1,
      requiresMutation: this.requiresMutation,
    });
    console.log(
      formatRuntimeDiagnosticLogLine(
        "runtime-kernel/native",
        "model-step-started",
        {
          runId: this.options.runId,
          sessionId: this.options.conversationId,
          step: this.stepsExecuted + 1,
          requiresMutation: this.requiresMutation,
        },
      ),
    );
  }

  private async recordModelStepCompleted(
    input: ProviderCallInput,
    finishReason: string | undefined,
    usage: LLMTextResponse["usage"],
  ): Promise<void> {
    await this.options.modelStepObserver?.completed({
      turnId: input.turn.id,
      step: this.stepsExecuted,
      requiresMutation: this.requiresMutation,
    });
    console.log(
      formatRuntimeDiagnosticLogLine(
        "runtime-kernel/native",
        "model-step-completed",
        {
          maxOutputTokens: this.outputBudget.maxOutputTokens,
          completionTokens: usage.completionTokens,
          reasoningTokens: usage.reasoningTokens,
          finishReason: finishReason && /^(?:length|max_tokens|max_output_tokens|completed|stop|tool-calls|tool_use|end_turn|content-filter|other|error)$/u.test(finishReason)
            ? finishReason : "unknown",
          runId: this.options.runId,
          sessionId: this.options.conversationId,
          step: this.stepsExecuted,
          ...this.execution.snapshot(),
          toolCalls: input.toolResults.length,
        },
      ),
    );
  }

  private async receiveAttempt(
    input: ProviderCallInput,
    request: LLMTextRequest,
  ) {
    let response: LLMTextResponse;
    let receipt: LLMTextResponse["usage"] | undefined;
    const attempt: LLMTextRequest = {
      ...request,
      onFailureUsage: usage => { receipt = usage; },
    };
    try {
      response = request.context.phase === "synthesis"
        ? await generateNativeProviderFinalRecovery(this.options.llmGateway, attempt)
        : await this.options.llmGateway.generateText(attempt);
    } catch (error) {
      if (error instanceof UsageSettlementError) return { error };
      if (receipt) {
        const failure = await this.settleDispatch(input, request, receipt);
        if (failure) return failure;
      }
      throw error;
    }
    if (response.duplicateReceipt) return { response };
    const failure = await this.settleDispatch(input, request, response.usage);
    return failure ?? { response };
  }

  // Protected local inference has no hosted ledger. Claim the dispatch before
  // yielding to the sink so concurrent deliveries cannot both increment usage.
  private settleDispatch(input: ProviderCallInput, request: LLMTextRequest, usage: LLMTextResponse["usage"]) {
    const key = request.context.idempotencyKey;
    if (!key) return { error: new Error("Missing native dispatch identity") };
    if (this.settledDispatches.has(key)) return;
    this.settledDispatches.add(key);
    return this.settleUsage(input, usage);
  }

  async #requestWithProviderRecovery(
    input: ProviderCallInput,
    { dispatch, ...context }: NativeProviderCallContext & {
      dispatch: Omit<NativeDispatchScope, "retryCount">;
    },
    buildRequest: (context: NativeProviderCallContext) => LLMTextRequest,
  ): Promise<LLMTextResponse> {
    let result;
    try {
      result = await runWithProviderRequestRecovery(
        async (retryCount) => {
          if (retryCount) await this.checkCost();
          // Hosted Stop can arrive during backoff without aborting this signal.
          if (retryCount || this.recoveryAttempt) {
            await assertNativeRunNotCancelled(this.options.isRunCancelled);
          }
          assertSignalNotAborted(input.signal);
          // Attach exactly one receipt continuation to this keyed request
          // before polling can detach it. Equal measurements remain distinct.
          const { threadId, turnId, runAttemptId, dispatchSequence } = dispatch;
          if (!Number.isSafeInteger(dispatchSequence) || dispatchSequence < 1 ||
              !Number.isSafeInteger(retryCount) || retryCount < 0) {
            throw new Error("Invalid native dispatch sequence");
          }
          const attemptContext = Object.freeze({
            ...context,
            idempotencyKey: buildProviderRecoveryIdempotencyKey(context.idempotencyKey, retryCount),
          });
          nativeDispatches.set(attemptContext, Object.freeze({
            threadId, turnId, runAttemptId, dispatchSequence, retryCount,
          }));
          return runWithNativeCancellationPolling(
            this.receiveAttempt(input, buildRequest(attemptContext)),
            async () => input.signal?.aborted || this.options.isRunCancelled(),
          );
        },
        {
          signal: input.signal,
          onRetry: async (delayMs, retryCount, reason) => {
            await assertNativeRunNotCancelled(this.options.isRunCancelled);
            assertSignalNotAborted(input.signal);
            await input.discardPreview?.();
            assertSignalNotAborted(input.signal);
            const progress = buildProviderRecoveryProgress({
              delayMs,
              retryCount,
              reason,
              turnId: input.turn.id,
            });
            await this.options.legacyObserver?.recordRunProgress(
              RUN_WORKFLOW_STEPS.EXECUTION,
              progress.title,
              progress.detail,
              "active",
              {
                displayMode: "visible",
                metadata: {
                  owner: "runtime-kernel-native",
                  ...progress.metadata,
                },
              },
            );
          },
        },
      );
    } catch (error) {
      assertSignalNotAborted(input.signal);
      if (
        error instanceof BudgetExceededError ||
        error instanceof SessionBudgetExceededError
      ) {
        this.stopAtLimit("cost_limit_exceeded");
      }
      throw error;
    }
    if ("error" in result.value) throw result.value.error;
    assertSignalNotAborted(input.signal);
    if (result.retryCount > 0) {
      await this.options.legacyObserver?.recordRunProgress(
        RUN_WORKFLOW_STEPS.EXECUTION,
        "Provider retry",
        "The provider retry window ended and model execution resumed.",
        "completed",
        {
          displayMode: "debug",
          metadata: {
            owner: "runtime-kernel-native",
            retryCount: result.retryCount,
            turnId: input.turn.id,
          },
        },
      );
    }
    return result.value.response;
  }

  private async collectNewToolResults(
    results: readonly ToolResult[],
  ): Promise<void> {
    const nextResults = results.slice(this.consumedToolResults);
    this.consumedToolResults = results.length;
    for (const result of nextResults) {
      const toolName = this.findToolName(result.toolCallId);
      const excerpt = (toolName === "run_executable" || toolName === "bash" || toolName === "shell_session") &&
        typeof result.output.content === "string" ? result.output.content : "";
      this.currentBatchResults.push({
        toolId: this.findProviderToolCallId(result.toolCallId),
        toolName,
        result: result.output,
        error: result.failure && excerpt
          ? `${result.failure.message}\n[Command output]\n${excerpt}`
          : result.failure?.message,
        terminalError: false,
      });
    }
    if (this.pendingToolCalls.length === 0 && this.currentBatchResults.length) {
      this.messages.push(buildToolResultMessage(this.currentBatchResults));
      this.currentBatchResults.length = 0;
    }
  }

  private shiftQueuedToolCall(): ProviderStep | null {
    const toolCall = this.pendingToolCalls.shift();
    if (!toolCall) {
      return null;
    }
    const callBatchId = this.pendingToolCallBatchId;
    if (this.pendingToolCalls.length === 0) this.pendingToolCallBatchId = null;
    const commentary = this.pendingCommentary;
    this.pendingCommentary = null;
    const reasoning = this.pendingReasoningSummary;
    this.pendingReasoningSummary = undefined;
    const protocolToolCallId = toProtocolId("toolcall", toolCall.id);
    this.providerToolCallIdentities.register(protocolToolCallId, toolCall.id);
    return {
      kind: "tool_call",
      ...(toolCall.toolName === "request_user_input" && this.options.maxToolCalls > 0
        ? { userInput: parseNativeQuestions(toolCall.args) }
        : toolCall.toolName === "propose_cloud_work" && this.options.input.mode === "build" && this.options.maxToolCalls > 0
          ? { userInput: parseCloudProposal(toolCall.args) }
          : Object.hasOwn(this.chat.tools, toolCall.toolName)
            ? { userInput: this.chatRequest(toolCall.toolName, toolCall.args) }
            : {}),
      itemId: ItemIdSchema.parse(toProtocolId("itm", toolCall.id)),
      content: ToolCallItemContentSchema.parse({
        toolCallId: protocolToolCallId,
        toolName: toolCall.toolName,
        input: toolCall.args,
        ...(callBatchId ? { callBatchId } : {}),
      }),
      ...(commentary ? { commentary } : {}),
      ...(reasoning ? { reasoning } : {}),
    };
  }

  // Receipt failures are data until outside transport recovery. Even a sink
  // timeout must never be classified as a retryable inference failure.
  async settleUsage(
    input: ProviderCallInput,
    usage: LLMTextResponse["usage"],
  ): Promise<{ error: unknown } | undefined> {
    try {
      if (!input.onResponseUsage) throw new Error("Missing native usage sink");
      await input.onResponseUsage(this.recordUsage(input, usage));
    } catch (error) {
      console.warn(formatRuntimeDiagnosticLogLine("runtime-kernel/native", "usage-unsettled", {
        runId: this.options.runId,
        turnId: input.turn.id,
        runAttemptId: input.runAttemptId,
        received: Boolean(usage),
      }));
      return { error };
    }
  }

  private recordUsage(input: ProviderCallInput, usage: LLMTextResponse["usage"]): UsageCostSnapshot {
    if (!usage) {
      throw new RuntimeKernelError("provider_failed", "Provider returned no usage record");
    }
    const snapshot = toUsageSnapshot(usage, input, {
      cumulativeTokens: this.cumulativeTokens + usage.totalTokens,
      cumulativeCost: this.cumulativeCost == null || usage.cost == null
        ? null
        : this.cumulativeCost + usage.cost,
    });
    this.cumulativeTokens = snapshot.cumulativeThreadTokens;
    this.cumulativeCost = snapshot.cumulativeThreadCost;
    return snapshot;
  }

  private shiftQueuedToolCallOrThrow(): ProviderStep {
    const step = this.shiftQueuedToolCall();
    if (!step) {
      throw new Error("[runtime-kernel/native] Missing queued tool call");
    }
    return step;
  }

  private findToolName(toolCallId: string): string {
    return this.toolNamesByCallId.get(toolCallId) ?? "unknown_tool";
  }

  private findProviderToolCallId(protocolToolCallId: string): string {
    return this.providerToolCallIdentities.toProviderId(protocolToolCallId);
  }

  private repairToolCalls(
    toolCalls: readonly AgenticLoopToolCall[],
  ): AgenticLoopToolCall[] {
    return toolCalls.map((toolCall) => ({
      ...toolCall,
      args: repairToolCallArgs(toolCall, this.lastToolArgsByName),
    }));
  }
}

function parseReasoningEffort(value: unknown) {
  const parsed = ReasoningEffortSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function repairToolCallArgs(
  toolCall: AgenticLoopToolCall,
  lastToolArgsByName: ReadonlyMap<string, Record<string, unknown>>,
): Record<string, unknown> {
  const args = isToolArgRecord(toolCall.args) ? { ...toolCall.args } : {};

  switch (toolCall.toolName) {
    case "read_file":
      return repairReadFileArgs(args, lastToolArgsByName.get("read_file"));
    case "list_files":
    case "glob":
    case "grep":
      return repairDirectoryToolArgs(args);
    default:
      return args;
  }
}

function repairReadFileArgs(
  args: Record<string, unknown>,
  previousArgs: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const repaired = { ...args };
  const aliasedPath =
    readStringToolArg(repaired.path) ??
    readStringToolArg(repaired.filePath) ??
    readStringToolArg(repaired.file) ??
    readStringToolArg(repaired.filename);
  if (aliasedPath) {
    repaired.path = aliasedPath;
    return repaired;
  }

  const previousPath = previousArgs
    ? readStringToolArg(previousArgs.path)
    : null;
  const hasWindowContinuation =
    typeof repaired.offset === "number" || typeof repaired.limit === "number";
  if (previousPath && hasWindowContinuation) {
    repaired.path = previousPath;
  }
  return repaired;
}

function repairDirectoryToolArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (readStringToolArg(args.path)) {
    return args;
  }

  return {
    ...args,
    path: ".",
  };
}

function readStringToolArg(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function isToolArgRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type KernelAgenticProviderOptions = ConstructorParameters<
  typeof KernelAgenticProvider
>[0];
export type NativeProviderToolTracker = Pick<
  KernelAgenticProvider,
  "recordToolStarted" | "recordToolCompleted" | "recordToolFailed"
>;
