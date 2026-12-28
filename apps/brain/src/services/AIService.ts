import { type VisibleDeltaSink } from "@legioncode/execution-engine/runtime/provider/streamingGeneration";
import { generateObject, NoObjectGeneratedError, type CoreMessage, type CoreTool } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type {
  ProviderModelTransport,
  ReasoningEffort,
} from "@repo/shared-types";
import type { Env } from "../types/ai";
import type { ProviderAdapter } from "./providers";
import { ProviderConfigService } from "./providers";
import {
  resolveModelSelection,
  mapProviderIdToRuntimeProvider,
  getRuntimeProviderFromAdapter,
  type GenerateTextResult,
  type SDKModelConfig,
  type GenerateStructuredResult,
  buildStructuredGenerationUsage,
  getStructuredGenerationMode,
} from "./ai";
import { resolveNativeProviderSelection, resolveSelectionWithPreferences } from "./ai/preference-selection";
import { resolveStructuredGenerationConfiguration } from "./ai/AIStructuredGenerationCoordinator";
import { DefaultAdapterService } from "./ai/DefaultAdapterService";
import {
  createChatStreamWithSelection,
  generateTextWithSelection,
} from "./ai/AITextGenerationCoordinator";
import type { StructuredGenerationInput } from "./ai/StructuredGenerationInput";
import type { ChatStreamInput } from "./ai/ChatStreamInput";
import { PROVIDER_SDK_MAX_RETRIES } from "@legioncode/execution-engine/runtime/provider/ProviderRequestPolicy";
import { createStructuredProviderInferenceAdapter } from "@legioncode/execution-engine/runtime/provider/ProviderInferenceFactory";

export class AIService {
  private adapter: ProviderAdapter;
  private defaultModel: string;
  private providerConfigService?: ProviderConfigService;
  constructor(
    private env: Env,
    providerConfigService?: ProviderConfigService,
  ) {
    this.adapter = DefaultAdapterService.createResillient(env);
    this.defaultModel = env.DEFAULT_MODEL ?? "model-unset";
    this.providerConfigService = providerConfigService;
  }

  getProvider(): string {
    const native = this.providerConfigService?.getNativeProviderSelection?.();
    if (native) return native.providerId;
    return this.adapter.provider;
  }
  getDefaultModel(): string {
    const native = this.providerConfigService?.getNativeProviderSelection?.();
    if (native) return native.modelId;
    return this.defaultModel;
  }

  resolveModelSelection(
    providerId?: string,
    modelId?: string,
    isByokOverride = false,
  ) {
    const native = resolveNativeProviderSelection(this.providerConfigService, providerId, modelId);
    const options = isByokOverride ? { isByokOverride } : undefined;
    return resolveModelSelection(
      native ? native.providerId : providerId,
      native ? native.modelId : modelId,
      this.adapter.provider,
      this.defaultModel,
      mapProviderIdToRuntimeProvider,
      getRuntimeProviderFromAdapter,
      options,
    );
  }

  async generateText({
    onVisibleDelta,
    messages,
    model,
    providerId,
    runtimeModelId,
    providerTransport,
    providerEndpoint,
    temperature = 0.7,
    maxOutputTokens,
    reasoningEffort,
    requestReasoningSummary,
    system,
    tools,
    signal,
  }: {
    messages: CoreMessage[];
    model?: string;
    providerId?: string;
    runtimeModelId?: string;
    providerTransport?: ProviderModelTransport;
    providerEndpoint?: string;
    temperature?: number;
    maxOutputTokens?: number;
    reasoningEffort?: ReasoningEffort;
    requestReasoningSummary?: boolean;
    system?: string;
    tools?: Record<string, CoreTool>;
    signal?: AbortSignal;
    onVisibleDelta?: VisibleDeltaSink;
  }, fetch?: typeof globalThis.fetch): Promise<GenerateTextResult> {
    const selection = await resolveSelectionWithPreferences({
      providerId,
      modelId: model,
      providerConfigService: this.providerConfigService,
      resolveSelection: (selectedProviderId, selectedModelId) =>
        this.resolveModelSelection(selectedProviderId, selectedModelId),
    });
    return generateTextWithSelection({
      fetch,
      onVisibleDelta,
      selection,
      defaultAdapter: this.adapter,
      env: this.env,
      providerConfigService: this.providerConfigService,
      providerId,
      runtimeModelId,
      providerTransport,
      providerEndpoint,
      messages,
      system,
      tools,
      temperature,
      maxOutputTokens,
      reasoningEffort,
      requestReasoningSummary,
      signal,
    });
  }

  async generateStructured<T>({
    messages,
    schema,
    model,
    providerId,
    runtimeModelId,
    providerTransport,
    providerEndpoint,
    temperature = 0.2,
    maxTokens,
    abortSignal,
    onUsage,
  }: StructuredGenerationInput<T>, fetch?: typeof globalThis.fetch): Promise<GenerateStructuredResult<T>> {
    abortSignal?.throwIfAborted();
    const selection = await resolveSelectionWithPreferences({
      providerId,
      modelId: model,
      providerConfigService: this.providerConfigService,
      resolveSelection: (selectedProviderId, selectedModelId) =>
        this.resolveModelSelection(selectedProviderId, selectedModelId),
    });
    abortSignal?.throwIfAborted();
    const configuration = await resolveStructuredGenerationConfiguration({
      selection, env: this.env, providerConfigService: this.providerConfigService,
      runtimeModelId, providerTransport, providerEndpoint,
    });
    abortSignal?.throwIfAborted();
    if (configuration.kind === "responses") {
      return createStructuredProviderInferenceAdapter({ ...configuration.config, fetch }).generate({
        messages, schema, model: configuration.model, temperature, onUsage,
        ...(maxTokens !== undefined ? { maxOutputTokens: maxTokens } : {}),
        ...(abortSignal ? { signal: abortSignal } : {}),
      });
    }
    const { config: sdkModelConfig, nativeStructured } = configuration;
    const sdkModel = this.createSDKModel(sdkModelConfig, fetch);

    const usageContext = {
      provider: nativeStructured ? sdkModelConfig.provider : selection.runtimeProvider,
      providerId: selection.providerId,
      baseURL: sdkModelConfig.baseURL,
      model: sdkModelConfig.model,
    };
    const result = await generateObject({
      model: sdkModel,
      messages,
      schema,
      temperature,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(abortSignal ? { abortSignal } : {}),
      mode: getStructuredGenerationMode(nativeStructured ? sdkModelConfig.provider : selection.runtimeProvider),
      maxRetries: PROVIDER_SDK_MAX_RETRIES,
    }).catch((error: unknown) => {
      if (NoObjectGeneratedError.isInstance(error) && error.usage) {
        onUsage?.(buildStructuredGenerationUsage({ ...usageContext, usage: error.usage }));
      }
      throw error;
    });

    return {
      object: result.object,
      usage: buildStructuredGenerationUsage({ ...usageContext, usage: result.usage }),
    };
  }

  async createChatStream({
    messages,
    system,
    tools,
    model,
    providerId,
    runtimeModelId,
    providerTransport,
    providerEndpoint,
    temperature = 0.7,
    reasoningEffort,
    onFinish,
    onChunk,
  }: ChatStreamInput, fetch?: typeof globalThis.fetch): Promise<ReadableStream<Uint8Array>> {
    const selection = await resolveSelectionWithPreferences({
      providerId,
      modelId: model,
      providerConfigService: this.providerConfigService,
      resolveSelection: (selectedProviderId, selectedModelId) =>
        this.resolveModelSelection(selectedProviderId, selectedModelId),
    });
    return createChatStreamWithSelection({
      fetch,
      selection,
      defaultAdapter: this.adapter,
      env: this.env,
      providerConfigService: this.providerConfigService,
      providerId,
      runtimeModelId,
      providerTransport,
      providerEndpoint,
      messages,
      system,
      tools,
      temperature,
      reasoningEffort,
      onFinish,
      onChunk,
    });
  }

  getProviderAdapter(): ProviderAdapter {
    return this.adapter;
  }

  private createSDKModel(config: SDKModelConfig, fetch?: typeof globalThis.fetch) {
    const { provider, apiKey, baseURL, model } = config;

    if (provider === "anthropic-native") {
      const client = createAnthropic({
        apiKey,
        fetch,
        baseURL,
      });
      return client(model);
    }

    if (provider === "google-native") {
      const client = createGoogleGenerativeAI({
        apiKey,
        fetch,
        baseURL,
      });
      return client(model);
    }

    const client = createOpenAI({
      baseURL,
      apiKey,
      fetch,
    });

    return client(model);
  }
}
