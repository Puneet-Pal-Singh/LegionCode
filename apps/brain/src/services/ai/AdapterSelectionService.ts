/**
 * AdapterSelectionService - Select and instantiate adapters
 *
 * Single Responsibility: Choose the right adapter based on selection info
 * and provider config state. Enforces strict mode for provider connectivity.
 *
 * Strict Mode (default):
 *   - If provider is not connected, throws ProviderNotConnectedError
 *
 * Compat Mode (BRAIN_RUNTIME_COMPAT_MODE=1):
 *   - Falls back to default adapter with structured logging
 */

import type { ProviderAdapter } from "../providers";
import type { ProviderConfigService } from "../providers";
import type { ModelSelection, RuntimeProvider } from "./ModelSelectionPolicy";
import { getRuntimeProviderFromAdapter } from "./ModelSelectionPolicy";
import type { ProviderTransportRoute } from "./ProviderTransportAdapterFactory";
import { createTransportAdapter } from "./ProviderTransportAdapterFactory";
import {
  createOpenAIAdapter,
  createAnthropicAdapter,
  createGoogleAdapter,
} from "./ProviderAdapterFactory";
import type { Env } from "../../types/ai";
import {
  ProviderNotConnectedError,
  ValidationError,
} from "../../domain/errors";
import { ProviderRegistryService } from "../providers";

/**
 * Get the appropriate adapter for a model selection.
 *
 * Strict Mode (default):
 *   - If selection specifies a provider, must be connected
 *   - Throws ProviderNotConnectedError if not connected
 *
 * Compat Mode (BRAIN_RUNTIME_COMPAT_MODE=1):
 *   - Falls back to default adapter if provider not connected
 *   - Logs fallback with structured reason code
 *
 * @param selection - The model selection result
 * @param defaultAdapter - The default adapter instance
 * @param env - Cloudflare environment
 * @param providerConfigService - Optional service for BYOK keys
 * @param correlationId - Optional correlation ID for error tracking
 * @returns The selected adapter
 * @throws ProviderNotConnectedError in strict mode if provider not connected
 */
export async function selectAdapter(
  selection: ModelSelection,
  defaultAdapter: ProviderAdapter,
  env: Env,
  providerConfigService?: ProviderConfigService,
  correlationId?: string,
  route?: ProviderTransportRoute,
  fetch?: typeof globalThis.fetch,
): Promise<ProviderAdapter> {
  if (fetch && (selection.fallback || !selection.providerId)) {
    throw new ValidationError("Guarded inference requires a selected provider.", "INVALID_PROVIDER_SELECTION");
  }
  // If fallback mode or same as default, use default
  if (selection.fallback) {
    return defaultAdapter;
  }

  if (
    !selection.providerId &&
    selection.runtimeProvider ===
      getRuntimeProviderFromAdapter(defaultAdapter.provider)
  ) {
    return defaultAdapter;
  }

  // Try to get override API key if provider was specified
  const credential = selection.providerId
    ? await providerConfigService?.resolveCredential(selection.providerId)
    : undefined;
  let overrideApiKey = credential?.apiKey;

  if (!overrideApiKey && selection.providerId === "axis") {
    const axisApiKey = env.AXIS_OPENROUTER_API_KEY?.trim();
    overrideApiKey =
      axisApiKey && axisApiKey.length > 0 ? axisApiKey : undefined;
  }

  // Provider was selected but not connected
  if (!overrideApiKey) {
    console.error("[ai/adapter-selection] provider not connected", {
      providerId: selection.providerId ?? selection.runtimeProvider,
      correlationId,
    });
    throw new ProviderNotConnectedError(
      selection.providerId ?? selection.runtimeProvider,
      correlationId,
    );
  }

  if (route) {
    const connectionConfig = credential?.connectionConfig;
    return createTransportAdapter(route, env, overrideApiKey, connectionConfig, fetch);
  }

  return createAdapterForProvider(
    selection.providerId,
    selection.runtimeProvider,
    env,
    overrideApiKey,
    fetch,
  );
}

/**
 * Create an adapter for a specific runtime provider.
 * @param provider - The runtime provider type
 * @param env - Cloudflare environment
 * @param overrideApiKey - The API key to use
 * @returns Configured ProviderAdapter
 */
function createAdapterForProvider(
  providerId: string | undefined,
  provider: RuntimeProvider,
  env: Env,
  overrideApiKey: string,
  fetch?: typeof globalThis.fetch,
): ProviderAdapter {
  const familyFactory = ADAPTER_FAMILY_FACTORIES[provider];
  if (!familyFactory) {
    throw new ValidationError(
      `Adapter family "${provider}" is not configured for runtime dispatch.`,
      "UNKNOWN_PROVIDER",
    );
  }
  return familyFactory(providerId, env, overrideApiKey, fetch);
}

const providerRegistryService = new ProviderRegistryService();

const ADAPTER_FAMILY_FACTORIES: Record<
  RuntimeProvider,
  (
    providerId: string | undefined,
    env: Env,
    overrideApiKey: string,
    fetch?: typeof globalThis.fetch,
  ) => ProviderAdapter
> = {
  "anthropic-native": (_providerId, env, overrideApiKey, fetch) =>
    createAnthropicAdapter(env, overrideApiKey, fetch),
  "openai-compatible": (providerId, env, overrideApiKey, fetch) => {
    if (!providerId) {
      throw new ValidationError(
        "OpenAI-compatible runtime dispatch requires an explicit provider ID.",
        "INVALID_PROVIDER_SELECTION",
      );
    }
    const providerEntry = providerRegistryService.getProvider(providerId);
    if (!providerEntry) {
      throw new ValidationError(
        `Provider "${providerId}" is not registered for adapter dispatch.`,
        "INVALID_PROVIDER_SELECTION",
      );
    }
    return createOpenAIAdapter(
      env,
      overrideApiKey,
      providerEntry.baseUrl,
      providerId,
      undefined,
      fetch,
    );
  },
  "google-native": (providerId, env, overrideApiKey, fetch) => {
    const resolvedProviderId = providerId ?? "google";
    const providerEntry =
      providerRegistryService.getProvider(resolvedProviderId);
    if (!providerEntry) {
      throw new ValidationError(
        `Provider "${resolvedProviderId}" is not registered for adapter dispatch.`,
        "INVALID_PROVIDER_SELECTION",
      );
    }
    return createGoogleAdapter(env, overrideApiKey, providerEntry.baseUrl, undefined, fetch);
  },
  "custom-http": () => {
    throw new ValidationError(
      "Custom-http adapter family is not wired for runtime inference yet.",
      "UNKNOWN_PROVIDER",
    );
  },
};
