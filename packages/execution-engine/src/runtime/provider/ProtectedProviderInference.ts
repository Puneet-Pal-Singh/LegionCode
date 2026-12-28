import {
  builtinProviderRegistry,
  normalizeRuntimeModelId,
  ProviderModelRouteResolver,
  resolveProviderRuntimeRoute,
} from "@repo/provider-core";
import { buildCloudflareAIRoute, buildCloudflareAIRouteHeaders } from "@repo/provider-core/discovery";
import {
  BYOKDiscoveredProviderModelSchema,
  ProviderIdSchema,
  ProviderConnectionConfigSchema,
  type ProviderConnectionConfig,
  type ProviderId,
  type BYOKDiscoveredProviderModel,
} from "@repo/shared-types";
import {
  ProviderError,
  type ProviderAdapter,
  type GenerationParams,
  type GenerationResult,
  type StreamChunk,
} from "./base/ProviderAdapter.js";
import { LLMUnusableResponseError } from "../llm/LLMGateway.js";
import { createProviderInferenceAdapter, preloadProviderTransport } from "./ProviderInferenceFactory.js";

/** Trusted process-only credential resolver. Never expose through public SDK or HTTP. */
export interface ProtectedProviderCredential {
  readonly apiKey: string;
  readonly connectionConfig?: ProviderConnectionConfig;
}

export interface ProtectedProviderInferenceOptions {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly model: BYOKDiscoveredProviderModel;
  readonly resolveCredential: (
    providerId: ProviderId,
    signal?: AbortSignal,
  ) => Promise<ProtectedProviderCredential | null>;
}

/** Local provider selection stays explicit; credential material lives only for one request. */
export function createProtectedProviderAdapter(
  options: ProtectedProviderInferenceOptions,
): ProviderAdapter {
  const providerId = ProviderIdSchema.safeParse(options.providerId);
  const provider = providerId.success
    ? builtinProviderRegistry.getProvider(providerId.data)
    : undefined;
  const parsedModel = BYOKDiscoveredProviderModelSchema.safeParse(options.model);
  const fixedRoute = resolveProviderRuntimeRoute(
    options.providerId,
    options.modelId,
  );
  if (
    !providerId.success ||
    !provider ||
    provider.launchStage !== "supported" ||
    !provider.authModes.includes("api_key") ||
    !parsedModel.success ||
    parsedModel.data.providerId !== providerId.data ||
    parsedModel.data.id !== options.modelId ||
    (parsedModel.data.availability !== undefined && parsedModel.data.availability !== "available")
  ) {
    throw configurationFailure();
  }
  // Copy trusted admission settings; later picker changes cannot retarget this adapter.
  const selection = {
    providerId: providerId.data,
    modelId: options.modelId,
    discoveredRoute: fixedRoute
      ? Object.freeze({ providerId: providerId.data, modelId: fixedRoute.runtimeModelId, transport: fixedRoute.providerTransport, endpoint: fixedRoute.providerEndpoint })
      : parsedModel.data.runtimeRoute ? Object.freeze({ ...parsedModel.data.runtimeRoute }) : undefined,
  };
  const runtimeModelId = normalizeRuntimeModelId(selection.providerId, selection.discoveredRoute?.modelId ?? selection.modelId);
  const routeResolver = new ProviderModelRouteResolver(builtinProviderRegistry, () => configurationFailure());
  const resolveCredential = options.resolveCredential;
  if (selection.discoveredRoute) preloadProviderTransport(selection.discoveredRoute.transport);

  const resolveAdapter = async (
    params: GenerationParams,
  ): Promise<ProviderAdapter> => {
    assertNotAborted(params.signal);
    if (
      params.model &&
      params.model !== selection.modelId &&
      params.model !== runtimeModelId
    ) {
      throw configurationFailure();
    }
    let credential: ProtectedProviderCredential | null;
    try {
      credential = await resolveCredential(selection.providerId, params.signal);
    } catch {
      assertNotAborted(params.signal);
      throw credentialFailure();
    }
    assertNotAborted(params.signal);
    if (
      !credential ||
      typeof credential.apiKey !== "string" ||
      !credential.apiKey.trim() ||
      credential.apiKey.length > 4096
    ) {
      throw credentialFailure();
    }
    if (credential.connectionConfig !== undefined) {
      const config = ProviderConnectionConfigSchema.safeParse(
        credential.connectionConfig,
      );
      if (!config.success || config.data.providerId !== selection.providerId)
        throw credentialFailure();
    }
    const route = routeResolver.resolve({ ...selection, connectionConfig: credential.connectionConfig });
    const config = credential.connectionConfig;
    const cloudflare = config && (config.providerId === "cloudflare-ai" || config.providerId === "cloudflare-workers-ai" || config.providerId === "cloudflare-ai-gateway") ? config : undefined;
    if (cloudflare && buildCloudflareAIRoute({ config: cloudflare, modelId: selection.modelId, transport: route.transport }) !== route.endpoint) {
      throw configurationFailure();
    }
    return createProviderInferenceAdapter({
      providerId: selection.providerId,
      transport: route.transport,
      endpoint: route.endpoint,
      defaultModel: route.runtimeModelId,
      headers: cloudflare ? buildCloudflareAIRouteHeaders(cloudflare) : undefined,
      apiKey: credential.apiKey,
    });
  };

  return {
    provider: selection.providerId,
    supportedModels: [selection.modelId],
    supportsModel: (modelId) =>
      modelId === selection.modelId || modelId === runtimeModelId,
    async generate(params): Promise<GenerationResult> {
      const adapter = await resolveAdapter(params);
      const { onFailureUsage, ...generation } = params;
      try {
        const result = await adapter.generate({
          ...generation,
          model: runtimeModelId,
        });
        assertNotAborted(params.signal);
        return result;
      } catch (error) {
        throw publicFailure(error, params.signal, onFailureUsage);
      }
    },
    async *generateStream(
      params,
    ): AsyncGenerator<StreamChunk, GenerationResult, unknown> {
      const adapter = await resolveAdapter(params);
      const { onFailureUsage, ...generation } = params;
      try {
        return yield* adapter.generateStream({
          ...generation,
          model: runtimeModelId,
        });
      } catch (error) {
        throw publicFailure(error, params.signal, onFailureUsage);
      }
    },
  };
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new ProviderError(
      "native",
      "Provider request was aborted",
      undefined,
      { code: "ABORTED", retryable: false },
    );
}

function configurationFailure(): ProviderError {
  return new ProviderError(
    "native",
    "Selected provider route or model is unavailable",
    undefined,
    { code: "INVALID_PROVIDER_CONFIGURATION", retryable: false },
  );
}

function credentialFailure(): ProviderError {
  return new ProviderError(
    "native",
    "Protected provider credentials are missing or unavailable",
    undefined,
    { code: "AUTH_FAILED", retryable: false },
  );
}

function publicFailure(
  error: unknown,
  signal: AbortSignal | undefined,
  onFailureUsage: GenerationParams["onFailureUsage"],
): ProviderError {
  assertNotAborted(signal);
  if (error instanceof LLMUnusableResponseError && error.usage) {
    const {
      promptTokens, completionTokens, totalTokens, measurementSource, reportedSide,
      cachedInputTokens, cacheWriteTokens, reasoningTokens,
    } = error.usage;
    onFailureUsage?.({
      promptTokens, completionTokens, totalTokens, measurementSource, reportedSide,
      cachedInputTokens, cacheWriteTokens, reasoningTokens,
    });
  }
  const failure = error instanceof ProviderError ? error : undefined;
  const status = failure?.statusCode;
  const statusCode =
    typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : undefined;
  const code =
    error instanceof LLMUnusableResponseError && error.anomalyCode === "INVALID_RESPONSE_CONTRACT"
      ? "INVALID_RESPONSE_CONTRACT"
      : publicFailureCode(failure?.code, statusCode);
  const deadline = failure?.retryAtMs;
  const validDeadline =
    typeof deadline === "number" && deadline > 0 && new Date(deadline).getTime() === deadline;
  // A malformed deadline must not turn into an earlier default retry.
  const retryable =
    failure?.retryable === true &&
    (status === undefined || statusCode !== undefined) &&
    (deadline === undefined || validDeadline) &&
    (code === "TIMEOUT" || code === "NETWORK_ERROR" || code === "PROVIDER_UNAVAILABLE");
  // Do not retain provider body, transport message or cause: any may echo the credential.
  return new ProviderError(
    "native",
    code === "ABORTED"
      ? "Provider request was aborted"
      : `Provider request failed${statusCode ? ` (HTTP ${statusCode})` : ""}`,
    undefined,
    {
      code,
      statusCode,
      retryable,
      ...(validDeadline ? { retryAtMs: deadline } : {}),
    },
  );
}

function publicFailureCode(
  code: ProviderError["code"],
  status: number | undefined,
): NonNullable<ProviderError["code"]> {
  if (code === "ABORTED") return code;
  if (status === 401 || status === 403) return "AUTH_FAILED";
  switch (code) {
    case "AUTH_FAILED":
    case "TIMEOUT":
    case "NETWORK_ERROR":
    case "INVALID_RESPONSE_CONTRACT":
    case "PROVIDER_QUOTA":
    case "PROVIDER_COOLDOWN":
    case "PROVIDER_OFFLINE":
    case "PAYLOAD_TOO_LARGE":
    case "context_length_exceeded":
      return code;
    default:
      return "PROVIDER_UNAVAILABLE";
  }
}
