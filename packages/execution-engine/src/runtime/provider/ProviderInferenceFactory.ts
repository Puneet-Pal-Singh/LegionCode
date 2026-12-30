import type { ZodSchema } from "zod";
import type { LLMUsage } from "../cost/types.js";
import type { ProviderModelTransport } from "@repo/shared-types";
import { ProviderError, type GenerationParams, type ProviderAdapter } from "./base/ProviderAdapter.js";

const transports = {
  "openai-responses": () => import("./adapters/OpenAIResponsesAdapter.js"),
  "anthropic-messages": () => import("./adapters/AnthropicMessagesAdapter.js"),
  "openai-chat-completions": () => import("./adapters/OpenAIAdapter.js"),
  "google-generative": () => import("./adapters/GoogleAdapter.js"),
};

/** Warm only module code. Configuration and credentials stay request-scoped. */
export function preloadProviderTransport(transport: ProviderModelTransport): void {
  if (transport === "cloudflare-ai-run") return;
  void transports[transport]().catch(() => {
    // An actual request will retry the import and surface any error.
  });
}

function deferredAdapter(provider: string, create: () => Promise<ProviderAdapter>): ProviderAdapter {
  let pending: Promise<ProviderAdapter> | undefined;
  const resolve = () => pending ??= create().catch(error => {
    pending = undefined;
    throw error;
  });
  // All four transports accept arbitrary model IDs. Route validation belongs
  // to the caller and still runs before generation.
  return {
    provider,
    supportedModels: [],
    supportsModel: () => true,
    async generate(params) {
      return (await resolve()).generate(params);
    },
    async *generateStream(params) {
      return yield* (await resolve()).generateStream(params);
    },
  };
}

/** Trusted composition supplies credential, route and defaults; adapters only translate inference. */
export interface ProviderInferenceConfiguration {
  readonly providerId: string;
  readonly transport: ProviderModelTransport;
  readonly endpoint: string;
  readonly apiKey: string;
  readonly defaultModel?: string;
  readonly headers?: Record<string, string>;
}

// Guarded requests must reach the concrete transport with their pre-dispatch
// callback intact. The general ProviderAdapter only forwards generation params.
export async function createResponsesAdapter(config: ProviderInferenceConfiguration) {
  if (config.transport !== "openai-responses") {
    throw new ProviderError(config.providerId, "Responses transport required", undefined,
      { code: "INVALID_PROVIDER_CONFIGURATION", retryable: false });
  }
  const { OpenAIResponsesAdapter } = await transports["openai-responses"]();
  return new OpenAIResponsesAdapter(config);
}

export function createProviderInferenceAdapter(
  config: ProviderInferenceConfiguration,
): ProviderAdapter {
  const { providerId, apiKey, defaultModel, endpoint } = config;
  switch (config.transport) {
    case "openai-responses":
      return deferredAdapter(providerId, () => createResponsesAdapter({ providerId, apiKey, defaultModel, endpoint, transport: "openai-responses" }));
    case "anthropic-messages":
      return deferredAdapter(providerId, async () => {
        const { AnthropicMessagesAdapter } = await transports["anthropic-messages"]();
        return new AnthropicMessagesAdapter({ providerId, apiKey, defaultModel, endpoint });
      });
    case "openai-chat-completions": {
      const headers = config.headers && { ...config.headers };
      return deferredAdapter(providerId, async () => {
        const { OpenAIAdapter } = await transports["openai-chat-completions"]();
        return new OpenAIAdapter({ providerId, apiKey, defaultModel, baseURL: toOpenAICompatibleBaseURL(endpoint), headers });
      });
    }
    case "google-generative":
      if (!apiKey?.trim()) throw new ProviderError("google", "Missing Google API key");
      return deferredAdapter(providerId, async () => {
        const { GoogleAdapter } = await transports["google-generative"]();
        return new GoogleAdapter({ providerId, apiKey, defaultModel, baseURL: endpoint });
      });
    default:
      throw new ProviderError(
        providerId,
        `Provider transport "${config.transport}" is not wired for runtime inference yet.`,
      );
  }
}

type StructuredParams<T> = GenerationParams & {
  readonly schema: ZodSchema<T>;
  readonly onUsage?: (usage: LLMUsage) => void;
};

export interface ProviderStructuredInferenceAdapter {
  generate<T>(params: StructuredParams<T>): Promise<{ object: T; usage: LLMUsage }>;
}

/** Structured transport is explicit; unsupported routes never select another API. */
export function createStructuredProviderInferenceAdapter(
  config: ProviderInferenceConfiguration,
): ProviderStructuredInferenceAdapter {
  if (config.transport !== "openai-responses" || Object.keys(config.headers ?? {}).length > 0) {
    throw new ProviderError(config.providerId, "Structured provider transport or header profile is unsupported", undefined,
      { code: "INVALID_PROVIDER_CONFIGURATION", retryable: false });
  }
  const settings = { ...config };
  return {
    async generate<T>({ schema, onUsage, ...params }: StructuredParams<T>) {
      return (await createResponsesAdapter(settings)).generateStructured(params, schema, onUsage);
    },
  };
}

export function toOpenAICompatibleBaseURL(endpoint: string): string {
  const trimmed = endpoint.replace(/\/$/, "");
  return trimmed.endsWith("/chat/completions")
    ? trimmed.slice(0, -"/chat/completions".length)
    : trimmed;
}
