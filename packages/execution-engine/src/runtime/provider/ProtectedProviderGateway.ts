import { PricingRegistry, registerRuntimeModelPricing } from "../cost/PricingRegistry.js";
import { PricingResolver } from "../cost/PricingResolver.js";
import { LLMUnusableResponseError } from "../llm/LLMGateway.js";
import { estimateRequest, failureReceipt, reconcileFailureUsage, reconcileUsage } from "../llm/RequestAccounting.js";
import { builtinProviderRegistry } from "@repo/provider-core";
import { generateWithVisibleDeltas } from "./streamingGeneration.js";
import { RunIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import type { ILLMGateway } from "../llm/types.js";
import { normalizeProviderTextResponse } from "../llm/ProviderTextResponse.js";
import { LegacyProviderTranscriptPartNormalizer } from "../llm/TranscriptPartNormalizer.js";
import { ProviderError } from "./base/ProviderAdapter.js";
import {
  createProtectedProviderAdapter,
  type ProtectedProviderInferenceOptions,
} from "./ProtectedProviderInference.js";

export type ProtectedProviderGatewayOptions = Omit<
  ProtectedProviderInferenceOptions,
  "providerId"
> & { readonly providerId: string };

/** Trusted runtime bridge; pricing, stepping and lifecycle remain with their existing owners. */
export function createProtectedProviderGateway(
  options: ProtectedProviderGatewayOptions,
): Pick<ILLMGateway, "generateText"> {
  const providerId = ProviderIdSchema.safeParse(options.providerId);
  if (!providerId.success) {
    throw new ProviderError(
      "native",
      "Selected provider is unavailable",
      undefined,
      {
        code: "INVALID_PROVIDER_CONFIGURATION",
        retryable: false,
      },
    );
  }
  const adapter = createProtectedProviderAdapter({
    ...options,
    providerId: providerId.data,
  });
  const streaming = builtinProviderRegistry.getProvider(providerId.data)?.capabilities.streaming;
  // Use the admitted catalog snapshot only. The lifecycle cost currency is USD.
  const registry = new PricingRegistry({});
  if (options.model.pricing?.currency === "USD") {
    registerRuntimeModelPricing(registry, {
      providerId: adapter.provider,
      modelId: options.modelId,
      pricing: options.model.pricing,
    });
  }
  const pricing = new PricingResolver(registry, { unknownPricingMode: "warn" });
  const normalizer = new LegacyProviderTranscriptPartNormalizer();
  return {
    async generateText(request) {
      const runId = RunIdSchema.safeParse(request.context.runId);
      const turnId = TurnIdSchema.safeParse(request.context.turnId);
      if (
        !runId.success ||
        !turnId.success ||
        (request.providerId !== undefined &&
          request.providerId !== adapter.provider) ||
        (request.runtimeModelId !== undefined &&
          !adapter.supportsModel(request.runtimeModelId))
      ) {
        throw new ProviderError(
          adapter.provider,
          "Native inference requires its explicit run, turn and selected provider",
          undefined,
          {
            code: "INVALID_PROVIDER_CONFIGURATION",
            retryable: false,
          },
        );
      }
      const estimate = estimateRequest({
        ...request,
        providerId: adapter.provider,
        providerTransport: options.model.runtimeRoute?.transport ?? request.providerTransport,
      });
      const result = await generateWithVisibleDeltas(adapter, {
        messages: request.messages,
        system: request.system,
        tools: request.tools,
        model: request.model,
        temperature: request.temperature,
        maxOutputTokens: request.maxOutputTokens,
        reasoningEffort: request.reasoningEffort,
        signal: request.signal,
      }, streaming ? request.onVisibleDelta : undefined).catch((error: unknown) => {
        if (error instanceof LLMUnusableResponseError && !request.signal?.aborted) {
          const usage = reconcileFailureUsage(estimate, error.usage);
          if (usage) {
            const price = pricing.resolve({ ...usage, model: options.modelId });
            request.onFailureUsage?.(failureReceipt(usage,
              price.pricingSource === "unknown" ? undefined : price.calculatedCostUsd));
          }
        }
        throw error;
      });
      const usage = reconcileUsage(result.usage, estimate);
      const price = pricing.resolve({ ...usage, model: options.modelId });
      if (price.pricingSource !== "unknown") usage.cost = price.calculatedCostUsd;
      return normalizeProviderTextResponse({
        result: {
          text: result.content,
          usage,
          finishReason: result.finishReason,
          toolCalls: result.toolCalls,
          transcriptParts: result.transcriptParts,
        },
        runId: runId.data,
        turnId: turnId.data,
        providerId: adapter.provider,
        outputIntent:
          request.context.phase === "synthesis" ? "final" : "intermediate",
        normalizer,
      });
    },
  };
}
