import type { CoreMessage } from "ai";
import type { NativeProviderRequests } from "./NativeProviderRequests.js";
import { observeProviderRequest } from "./ObserveProviderRequest.js";
import type { BudgetPolicy } from "../cost/BudgetManager.js";
import type { CostEvent, LLMUsage } from "../cost/types.js";
import type { ICostLedger } from "../cost/CostLedger.js";
import type {
  IPricingResolver,
  PricingResolution,
} from "../cost/PricingResolver.js";
import { formatRuntimeDiagnosticLogLine } from "../lib/RuntimeDiagnosticLog.js";
import type {
  ILLMGateway,
  LLMExecutionLane,
  LLMCallContext,
  NativeDispatchScope,
  LLMRuntimeAIService,
  LLMTextRequest,
  LLMTextResponse,
  LLMStructuredRequest,
  LLMStructuredResponse,
  ProviderCapabilityFlags,
  ProviderCapabilityResolver,
} from "./types.js";
import {
  LegacyProviderTranscriptPartNormalizer,
  type TranscriptPartNormalizer,
} from "./TranscriptPartNormalizer.js";
import { normalizeProviderTextResponse } from "./ProviderTextResponse.js";
import { describeLLMFailure } from "./LLMFailureDiagnostic.js";

import { estimateInputUsage, estimateRequest, pricedReceipt, reconcileFailureUsage, reconcileUsage } from "./RequestAccounting.js";

const DEFAULT_COMPLETION_TOKENS = 500;
const DEFAULT_TEXT_TIMEOUT_MS = 20_000;

const FAST_TASK_TEXT_TIMEOUT_MS = 60_000;
const STANDARD_TASK_TEXT_TIMEOUT_MS = 90_000;
const SLOW_TASK_TEXT_TIMEOUT_MS = 150_000;
const MAX_TASK_TEXT_TIMEOUT_MS = 180_000;
const DEFAULT_STRUCTURED_TIMEOUT_MS = 45_000;

// Only the original in-process context carries attribution. A matching key,
// a copied context or provider metadata cannot supply a dispatch identity.
const nativeDispatches = new WeakMap<LLMCallContext, NativeDispatchScope>();

export function bindNativeDispatch<T extends LLMCallContext>(
  context: T,
  scope: NativeDispatchScope,
): T {
  if (!context.idempotencyKey || context.turnId !== scope.turnId ||
      !Number.isSafeInteger(scope.dispatchSequence) || scope.dispatchSequence < 1 ||
      !Number.isSafeInteger(scope.retryCount) || scope.retryCount < 0 ||
      nativeDispatches.has(context)) {
    throw new Error("Invalid native dispatch binding");
  }
  nativeDispatches.set(Object.freeze(context), Object.freeze(scope));
  return context;
}

export interface LLMGatewayDependencies {
  requestOwner?: Pick<NativeProviderRequests, "track">;
  aiService: LLMRuntimeAIService;
  budgetPolicy: BudgetPolicy;
  costLedger: ICostLedger;
  pricingResolver: IPricingResolver;
  providerCapabilityResolver?: ProviderCapabilityResolver;
  transcriptPartNormalizer?: TranscriptPartNormalizer;
}

/** Settlement failures must bypass transport recovery, including storage timeouts. */
export class UsageSettlementError extends Error {
  constructor(cause: unknown) {
    super("Provider usage settlement failed", { cause });
    this.name = "UsageSettlementError";
  }
}

export class LLMTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly phase: LLMCallContext["phase"];
  readonly operation: "structured" | "text";

  constructor(input: {
    timeoutMs: number;
    phase: LLMCallContext["phase"];
    operation: "structured" | "text";
  }) {
    const { timeoutMs, phase, operation } = input;
    super(
      `[llm/gateway] ${operation} call timed out after ${timeoutMs}ms (phase=${phase})`,
    );
    this.name = "LLMTimeoutError";
    this.timeoutMs = timeoutMs;
    this.phase = phase;
    this.operation = operation;
  }
}

export class LLMUnusableResponseError extends Error {
  readonly providerId: string;
  readonly modelId: string;
  readonly anomalyCode: string;
  readonly finishReason?: string;
  readonly statusCode?: number;
  readonly usage?: LLMUsage;

  constructor(input: {
    providerId: string;
    modelId: string;
    anomalyCode: string;
    finishReason?: string;
    statusCode?: number;
    usage?: LLMUsage;
  }) {
    const {
      providerId,
      modelId,
      anomalyCode,
      finishReason,
      statusCode,
      usage,
    } = input;
    super(
      `[llm/gateway] Unusable response from ${providerId}:${modelId} (${anomalyCode})`,
    );
    this.name = "LLMUnusableResponseError";
    this.providerId = providerId;
    this.modelId = modelId;
    this.anomalyCode = anomalyCode;
    this.finishReason = finishReason;
    this.statusCode = statusCode;
    this.usage = usage;
  }
}

export class LLMGateway implements ILLMGateway {
  private readonly transcriptPartNormalizer: TranscriptPartNormalizer;

  constructor(private deps: LLMGatewayDependencies) {
    this.transcriptPartNormalizer =
      deps.transcriptPartNormalizer ??
      new LegacyProviderTranscriptPartNormalizer();
  }

  async generateText(req: LLMTextRequest): Promise<LLMTextResponse> {
    req.signal?.throwIfAborted();
    this.assertProviderCapabilities(req);
    // Snapshot the bound context before budget I/O and retain it through late settlement.
    const nativeRequest = nativeDispatches.has(req.context) ? { ...req } : undefined;
    const estimatedUsage = this.estimateUsage(req);
    await this.preflight(req, estimatedUsage);
    req.signal?.throwIfAborted();
    this.assertPricingAllowed(req.context, estimatedUsage);
    const requestWithIdempotency = nativeRequest ?? this.withIdempotencyKey(
      req,
      req.context.idempotencyKey ??
        this.createIdempotencyKey(),
    );

    let result: Awaited<ReturnType<LLMRuntimeAIService["generateText"]>> & { duplicateReceipt?: true };
    const timeoutMs = this.resolveTextTimeoutMs(req);
    const startedAt = Date.now();
    console.log(
      formatRuntimeDiagnosticLogLine("llm/gateway", "text-started", {
        runId: req.context.runId,
        sessionId: req.context.sessionId,
        phase: req.context.phase,
        providerId: req.providerId ?? null,
        modelId: req.runtimeModelId ?? req.model ?? null,
        timeoutMs,
        messageCount: req.messages.length,
        messageRoles: summarizeCoreMessageRoles(req.messages),
        toolDefinitionCount: req.tools ? Object.keys(req.tools).length : 0,
      }),
    );
    const publish = req.onVisibleDelta && req.providerId &&
      this.deps.providerCapabilityResolver?.getCapabilities(req.providerId)?.streaming !== false &&
      this.transcriptPartNormalizer instanceof LegacyProviderTranscriptPartNormalizer
        ? req.onVisibleDelta : undefined;
    try {
      result = await observeProviderRequest({
        owner: this.deps.requestOwner,
        signal: req.signal,
        timeoutMs,
        timeoutError: () => new LLMTimeoutError({ timeoutMs, phase: req.context.phase, operation: "text" }),
        perform: async (signal, received) => {
          let response: Awaited<ReturnType<LLMRuntimeAIService["generateText"]>>;
          try {
            response = await this.deps.aiService.generateText({
              ...(publish ? { onVisibleDelta: async (delta: string) => {
                signal.throwIfAborted();
                await publish(delta);
              } } : {}),
              messages: req.messages,
              model: req.model,
              providerId: req.providerId,
              runtimeModelId: req.runtimeModelId,
              providerTransport: req.providerTransport,
              providerEndpoint: req.providerEndpoint,
              temperature: req.temperature,
              maxOutputTokens: req.maxOutputTokens,
              reasoningEffort: req.reasoningEffort,
              system: req.system,
              tools: req.tools,
              signal,
            });
          } catch (error) {
            received();
            if (error instanceof LLMUnusableResponseError) {
              await this.recordFailureReceipt(requestWithIdempotency, estimatedUsage, signal, error.usage);
            }
            throw error;
          }
          received();
          const receipt = await this.recordResponseUsage(requestWithIdempotency, estimatedUsage, response.usage, signal);
          return { ...response, usage: receipt.usage, duplicateReceipt: receipt.duplicateReceipt };
        },
      });
    } catch (error) {
      const failure = describeLLMFailure(error);
      console.error(
        formatRuntimeDiagnosticLogLine("llm/gateway", "text-failed", {
          runId: req.context.runId,
          sessionId: req.context.sessionId,
          phase: req.context.phase,
          providerId: req.providerId ?? null,
          modelId: req.runtimeModelId ?? req.model ?? null,
          elapsedMs: Date.now() - startedAt,
          statusCode: failure.statusCode,
          retryable: failure.retryable,
        }),
      );
      if (error instanceof LLMTimeoutError) {
        console.error(
          formatRuntimeDiagnosticLogLine("llm/gateway", "text-timeout", {
            runId: req.context.runId,
            sessionId: req.context.sessionId,
            phase: req.context.phase,
            providerId: req.providerId ?? null,
            modelId: req.runtimeModelId ?? req.model ?? null,
            timeoutMs: error.timeoutMs,
            elapsedMs: Date.now() - startedAt,
            messageCount: req.messages.length,
            toolDefinitionCount: req.tools ? Object.keys(req.tools).length : 0,
          }),
        );
      }
      throw error;
    }

    console.log(
      formatRuntimeDiagnosticLogLine("llm/gateway", "text-completed", {
        runId: req.context.runId,
        sessionId: req.context.sessionId,
        phase: req.context.phase,
        providerId: req.providerId ?? null,
        modelId: req.runtimeModelId ?? req.model ?? null,
        elapsedMs: Date.now() - startedAt,
        responseChars: result.text?.length ?? 0,
        finishReason: result.finishReason ?? null,
        toolCallCount: result.toolCalls?.length ?? 0,
      }),
    );

    return normalizeProviderTextResponse({
      result,
      duplicateReceipt: result.duplicateReceipt,
      runId: req.context.runId,
      turnId: req.context.turnId ?? req.context.runId,
      providerId: req.providerId ?? "unknown",
      outputIntent:
        req.context.phase === "synthesis" ? "final" : "intermediate",
      normalizer: this.transcriptPartNormalizer,
    });
  }

  async generateStructured<T>(
    req: LLMStructuredRequest<T>,
  ): Promise<LLMStructuredResponse<T>> {
    req.signal?.throwIfAborted();
    this.assertProviderCapabilities(req);
    const estimate = this.estimateUsage(req);
    await this.preflight(req, estimate);
    req.signal?.throwIfAborted();
    this.assertPricingAllowed(req.context, estimate);
    const request = this.withIdempotencyKey(req, req.context.idempotencyKey ?? this.createIdempotencyKey());
    const timeoutMs = req.timeoutMs ?? DEFAULT_STRUCTURED_TIMEOUT_MS;
    return observeProviderRequest({
      owner: this.deps.requestOwner,
      signal: req.signal,
      timeoutMs,
      timeoutError: () => new LLMTimeoutError({ timeoutMs, phase: req.context.phase, operation: "structured" }),
      perform: async (abortSignal, received) => {
        let receipt: LLMUsage | undefined;
        let result: { object: T; usage: LLMUsage };
        try {
          result = await this.deps.aiService.generateStructured({
            messages: req.messages,
            schema: req.schema,
            model: req.model,
            providerId: req.providerId,
            runtimeModelId: req.runtimeModelId,
            providerTransport: req.providerTransport,
            providerEndpoint: req.providerEndpoint,
            temperature: req.temperature,
            abortSignal,
            onUsage: usage => { receipt = usage; },
          });
        } catch (error) {
          received();
          await this.recordFailureReceipt(request, estimate, abortSignal, receipt);
          throw error;
        }
        received();
        const { usage } = await this.recordResponseUsage(request, estimate, result.usage, abortSignal);
        return { object: result.object, usage };
      },
    });
  }

  async generateStream(
    req: LLMTextRequest,
  ): Promise<ReadableStream<Uint8Array>> {
    this.assertProviderCapabilities(req);
    const estimatedUsage = this.estimateUsage(req);
    await this.preflight(req, estimatedUsage);
    this.assertPricingAllowed(req.context, estimatedUsage);
    const requestWithIdempotency = this.withIdempotencyKey(
      req,
      req.context.idempotencyKey ??
        this.createIdempotencyKey(),
    );
    let didPersistCost = false;
    let persistPromise: Promise<void> | null = null;
    const persistOnce = async (usage: LLMUsage): Promise<void> => {
      if (didPersistCost) {
        return;
      }
      if (!persistPromise) {
        persistPromise = this.persistCostEvent(requestWithIdempotency, usage)
          .then(() => {
            didPersistCost = true;
          })
          .finally(() => {
            persistPromise = null;
          });
      }
      await persistPromise;
    };

    const upstream = await this.deps.aiService.createChatStream({
      messages: req.messages,
      system: req.system,
      tools: req.tools,
      model: req.model,
      providerId: req.providerId,
      runtimeModelId: req.runtimeModelId,
      providerTransport: req.providerTransport,
      providerEndpoint: req.providerEndpoint,
      temperature: req.temperature,
      reasoningEffort: req.reasoningEffort,
      onFinish: async (finalResult) => {
        const usage = this.normalizeUsage(finalResult.usage, estimatedUsage);
        await persistOnce(usage);
      },
    });

    const reader = upstream.getReader();
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            if (!didPersistCost) {
              await persistOnce(estimatedUsage);
            }
            controller.close();
            return;
          }
          if (chunk.value) {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          if (!didPersistCost) {
            try {
              await persistOnce(estimatedUsage);
            } catch {
              console.error(
                "[llm/gateway] failed to persist fallback stream cost after read error",
              );
            }
          }
          controller.error(error);
        }
      },
      cancel: async (reason) => {
        try {
          await reader.cancel(reason);
        } finally {
          if (!didPersistCost) {
            try {
              await persistOnce(estimatedUsage);
            } catch {
              console.error(
                "[llm/gateway] failed to persist fallback stream cost after cancellation",
              );
            }
          }
        }
      },
    });
  }

  private async preflight(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
    usage: LLMUsage,
  ): Promise<void> {
    console.log(
      `[llm/gateway] preflight phase=${req.context.phase} run=${req.context.runId}`,
    );
    await this.deps.budgetPolicy.preflight(req.context, usage);
  }

  private estimateUsage(req: LLMTextRequest | LLMStructuredRequest<unknown>) {
    const provider = req.providerId ?? this.deps.aiService.getProvider();
    const model = req.model ?? this.deps.aiService.getDefaultModel();
    const requestEstimate = estimateRequest({ ...req, providerId: provider, model });
    const promptTokens = estimateInputUsage(requestEstimate);
    return {
      provider,
      model,
      requestEstimate,
      measurementSource: "estimate",
      promptTokens,
      completionTokens: DEFAULT_COMPLETION_TOKENS,
      totalTokens: promptTokens + DEFAULT_COMPLETION_TOKENS,
    } satisfies LLMUsage;
  }

  private normalizeUsage(
    usage: LLMUsage,
    estimate: ReturnType<LLMGateway["estimateUsage"]>,
  ): LLMUsage {
    return reconcileUsage({
      ...usage,
      provider: usage.provider || estimate.provider,
      model: usage.model || estimate.model,
    }, estimate.requestEstimate);
  }

  private async recordFailureReceipt(
    request: LLMTextRequest | LLMStructuredRequest<unknown>,
    estimate: ReturnType<LLMGateway["estimateUsage"]>,
    signal: AbortSignal,
    receipt?: LLMUsage,
  ): Promise<void> {
    if (!receipt) return;
    const usage = reconcileFailureUsage(estimate.requestEstimate, {
      ...receipt,
      provider: receipt.provider || estimate.provider,
      model: receipt.model || estimate.model,
    });
    if (!usage) return;
    const price = await this.persistCostEvent(request, usage);
    // Detached requests still own the ledger write, never a late publication.
    if (price.appended && !signal.aborted) {
      request.onFailureUsage?.(pricedReceipt(usage,
        price.pricingSource === "unknown" ? undefined : price.calculatedCostUsd));
    }
  }

  private async recordResponseUsage(
    request: LLMTextRequest | LLMStructuredRequest<unknown>,
    estimate: ReturnType<LLMGateway["estimateUsage"]>,
    receipt: LLMUsage,
    signal: AbortSignal,
  ): Promise<{ usage: LLMUsage; duplicateReceipt?: true }> {
    const usage = this.normalizeUsage(receipt, estimate);
    if (usage.measurementSource !== "provider" && !usage.reportedSide) signal.throwIfAborted();
    const price = await this.persistCostEvent(request, usage);
    if (price.appended) return { usage: withResolvedCost(usage, price) };

    // A repeated dispatch can return different counts or hit a new rate.
    // Keep the first committed receipt authoritative even for direct callers.
    try {
      const events = await this.deps.costLedger.getEvents(request.context.runId);
      const original = events.find(event => event.idempotencyKey === request.context.idempotencyKey);
      if (!original) throw new Error("Missing original cost receipt");
      return {
        duplicateReceipt: true,
        usage: pricedReceipt(original, original.pricingSource === "unknown" ? undefined : original.calculatedCostUsd),
      };
    } catch (error) {
      throw new UsageSettlementError(error);
    }
  }

  private async persistCostEvent(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
    usage: LLMUsage,
  ): Promise<PricingResolution & { appended: boolean }> {
    const resolved = this.deps.pricingResolver.resolve(usage, usage.raw);
    const idempotencyKey =
      req.context.idempotencyKey ??
      this.createIdempotencyKey();

    const nativeDispatch = nativeDispatches.get(req.context);
    const event: CostEvent = {
      ...(nativeDispatch ? { nativeDispatch } : {}),
      eventId: crypto.randomUUID(),
      idempotencyKey,
      runId: req.context.runId,
      sessionId: req.context.sessionId,
      taskId: req.context.taskId,
      agentType: req.context.agentType,
      phase: req.context.phase,
      provider: usage.provider,
      model: usage.model,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      measurementSource: usage.measurementSource,
      requestEstimate: usage.requestEstimate,
      ...(usage.reportedSide ? { reportedSide: usage.reportedSide } : {}),
      cachedInputTokens: usage.cachedInputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
      providerCostUsd: resolved.providerCostUsd,
      calculatedCostUsd: resolved.calculatedCostUsd,
      pricingSource: resolved.pricingSource,
      createdAt: new Date().toISOString(),
    };

    let appended: boolean;
    try {
      appended = await this.deps.costLedger.append(event);
      if (appended) {
        await this.deps.budgetPolicy.postCommit(req.context, resolved.calculatedCostUsd);
      }
    } catch (error) {
      throw new UsageSettlementError(error);
    }
    if (resolved.shouldBlock) {
      console.warn(
        `[llm/gateway] unknown pricing persisted post-call for ${usage.provider}:${usage.model}`,
      );
    }
    return { ...resolved, appended };
  }

  private assertPricingAllowed(context: LLMCallContext, usage: LLMUsage): void {
    const resolved = this.deps.pricingResolver.resolve(usage, usage.raw);
    if (resolved.shouldBlock) {
      throw new UnknownPricingError(usage.provider, usage.model, context.phase);
    }
  }

  private assertProviderCapabilities(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
  ): void {
    if (!req.providerId || !req.model) {
      throw new ProviderCapabilityError(
        "INVALID_PROVIDER_SELECTION",
        req.providerId ?? "unset",
        req.model ?? "unset",
      );
    }

    const resolver = this.deps.providerCapabilityResolver;
    if (!resolver) {
      return;
    }

    const capabilities = resolver.getCapabilities(req.providerId);
    if (!capabilities) {
      throw new ProviderCapabilityError(
        "INVALID_PROVIDER_SELECTION",
        req.providerId,
        req.model,
      );
    }

    if (!resolver.isModelAllowed(req.providerId, req.model)) {
      throw new ProviderCapabilityError(
        "MODEL_NOT_ALLOWED",
        req.providerId,
        req.model,
      );
    }

    this.assertToolSupport(req, capabilities);
    this.assertStructuredOutputSupport(req, capabilities);
    this.assertExecutionLaneSupport(req, resolver, req.providerId, req.model);
  }

  private assertToolSupport(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
    capabilities: ProviderCapabilityFlags,
  ): void {
    if ("tools" in req && req.tools && Object.keys(req.tools).length > 0) {
      if (!capabilities.tools) {
        throw new ProviderCapabilityError(
          "TOOLS_NOT_SUPPORTED",
          req.providerId ?? "unset",
          req.model ?? "unset",
        );
      }
    }
  }

  private assertStructuredOutputSupport(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
    capabilities: ProviderCapabilityFlags,
  ): void {
    if (!isStructuredRequest(req)) {
      return;
    }
    if (capabilities.structuredOutputs) {
      return;
    }
    throw new ProviderCapabilityError(
      "STRUCTURED_OUTPUTS_NOT_SUPPORTED",
      req.providerId ?? "unset",
      req.model ?? "unset",
    );
  }

  private assertExecutionLaneSupport(
    req: LLMTextRequest | LLMStructuredRequest<unknown>,
    resolver: ProviderCapabilityResolver,
    providerId: string,
    modelId: string,
  ): void {
    const executionLane = resolveExecutionLane(req);
    if (executionLane === "chat_only") {
      return;
    }

    const profile = resolver.getExecutionProfile(providerId, modelId);
    if (!profile) {
      throw new ProviderCapabilityError(
        "EXECUTION_LANE_UNSUPPORTED",
        providerId,
        modelId,
        executionLane,
        "Missing execution profile for selected provider/model.",
      );
    }

    const laneSupport = profile.supportedLanes[executionLane];
    if (laneSupport.supported) {
      return;
    }

    throw new ProviderCapabilityError(
      "EXECUTION_LANE_UNSUPPORTED",
      providerId,
      modelId,
      executionLane,
      laneSupport.reason,
    );
  }

  private withIdempotencyKey<
    T extends LLMTextRequest | LLMStructuredRequest<unknown>,
  >(req: T, idempotencyKey: string): T {
    return {
      ...req,
      context: {
        ...req.context,
        idempotencyKey,
      },
    };
  }

  // Caller keys identify retries. Equal token counts do not identify calls.
  private createIdempotencyKey(): string {
    return `llm:${crypto.randomUUID()}`;
  }

  private resolveTextTimeoutMs(req: LLMTextRequest): number {
    if (req.context.phase !== "task") {
      return typeof req.timeoutMs === "number"
        ? req.timeoutMs
        : DEFAULT_TEXT_TIMEOUT_MS;
    }

    const requestedTimeoutMs =
      typeof req.timeoutMs === "number"
        ? req.timeoutMs
        : this.resolveTaskTimeoutByLatencyTier(req.providerId, req.model);

    return clampTaskTextTimeoutMs(requestedTimeoutMs);
  }

  private resolveTaskTimeoutByLatencyTier(
    providerId?: string,
    modelId?: string,
  ): number {
    if (!providerId || !modelId) {
      return STANDARD_TASK_TEXT_TIMEOUT_MS;
    }

    const profile = this.deps.providerCapabilityResolver?.getExecutionProfile(
      providerId,
      modelId,
    );
    switch (profile?.latencyTier) {
      case "fast":
        return FAST_TASK_TEXT_TIMEOUT_MS;
      case "slow":
        return SLOW_TASK_TEXT_TIMEOUT_MS;
      case "standard":
      default:
        return STANDARD_TASK_TEXT_TIMEOUT_MS;
    }
  }
}

function summarizeCoreMessageRoles(messages: readonly CoreMessage[]): string {
  const counts = new Map<string, number>();
  for (const message of messages) {
    counts.set(message.role, (counts.get(message.role) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([role, count]) => `${role}:${count}`)
    .join(",");
}

function clampTaskTextTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs)) {
    return STANDARD_TASK_TEXT_TIMEOUT_MS;
  }

  return Math.min(Math.max(1, timeoutMs), MAX_TASK_TEXT_TIMEOUT_MS);
}

export class UnknownPricingError extends Error {
  constructor(provider: string, model: string, phase: string) {
    super(
      `[llm/gateway] Unknown pricing policy blocked execution for ${provider}:${model} in phase ${phase}`,
    );
    this.name = "UnknownPricingError";
  }
}

export class ProviderCapabilityError extends Error {
  constructor(
    public readonly code:
      | "MODEL_NOT_ALLOWED"
      | "INVALID_PROVIDER_SELECTION"
      | "TOOLS_NOT_SUPPORTED"
      | "STRUCTURED_OUTPUTS_NOT_SUPPORTED"
      | "EXECUTION_LANE_UNSUPPORTED",
    public readonly providerId: string,
    public readonly modelId: string,
    public readonly lane?: LLMExecutionLane,
    public readonly reason?: string,
  ) {
    super(
      buildProviderCapabilityErrorMessage(
        code,
        providerId,
        modelId,
        lane,
        reason,
      ),
    );
    this.name = "ProviderCapabilityError";
  }
}

function resolveExecutionLane(
  req: LLMTextRequest | LLMStructuredRequest<unknown>,
): LLMExecutionLane {
  if (isStructuredRequest(req) && req.context.phase === "planning") {
    return "structured_planning_required";
  }
  if (req.context.phase === "task") {
    return "single_agent_action";
  }
  if ("tools" in req && req.tools && Object.keys(req.tools).length > 0) {
    return "single_agent_action";
  }
  return "chat_only";
}

function isStructuredRequest(
  req: LLMTextRequest | LLMStructuredRequest<unknown>,
): req is LLMStructuredRequest<unknown> {
  return "schema" in req;
}

function buildProviderCapabilityErrorMessage(
  code:
    | "MODEL_NOT_ALLOWED"
    | "INVALID_PROVIDER_SELECTION"
    | "TOOLS_NOT_SUPPORTED"
    | "STRUCTURED_OUTPUTS_NOT_SUPPORTED"
    | "EXECUTION_LANE_UNSUPPORTED",
  providerId: string,
  modelId: string,
  lane?: LLMExecutionLane,
  reason?: string,
): string {
  const laneSegment = lane ? ` lane=${lane}` : "";
  const reasonSegment = reason ? ` reason=${reason}` : "";
  return `[llm/gateway] ${code} for provider=${providerId} model=${modelId}${laneSegment}.${reasonSegment}`.trim();
}

function withResolvedCost(
  usage: LLMUsage,
  pricing: PricingResolution,
): LLMUsage {
  return pricing.pricingSource === "unknown"
    ? usage
    : { ...usage, cost: pricing.calculatedCostUsd };
}
