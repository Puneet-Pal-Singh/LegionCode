/**
 * LLMRuntimeFactory - Build LLM runtime dependencies.
 *
 * Single Responsibility: Create LLM gateway and related services.
 * Encapsulates provider validation, AI service setup, and LLM gateway construction.
 */

import { RuntimeKernelError } from "@repo/runtime-kernel";
import { NativeRunCancelledError } from "@legioncode/execution-engine/runtime/engine/NativeRunCancellation";
import type { Env } from "../../types/ai";
import { AIService } from "../../services/AIService";
import type { NativeProviderCredentialContext } from "../../services/providers/NativeProviderCredentialResolver";
import {
  ProviderConfigService,
  ProviderRegistryService,
} from "../../services/providers";
import { ProviderValidationService } from "../../services/ProviderValidationService";
import { readByokEncryptionKey } from "../../services/providers/provider-encryption-key";
import { createPostgresProviderConfigService } from "../../services/providers/stores/PostgresStoreFactory";
import type { ProviderStoreScopeInput } from "../../types/provider-scope";
import {
  logErrorRateLimited,
  logWarnRateLimited,
} from "../../lib/rate-limited-log";
import type {
  LLMRuntimeAIService,
  LLMGateway,
  PricingRegistry,
  PricingResolver,
  CostLedger,
  CostTracker,
  BudgetManager,
} from "@legioncode/execution-engine/runtime";
import { LLMGateway as LLMGatewayImpl } from "@legioncode/execution-engine/runtime";
import { NativeProviderRequests } from "@legioncode/execution-engine/runtime/llm/NativeProviderRequests";

interface BuildDispatchGuard {
  assertActive(): Promise<void>;
  assertCanDispatch(): void;
}

// SDKs can wrap fetch failures as retryable provider errors. Retain the
// original denial privately so only the active kernel settles the turn.
async function guardedGeneration<T>(guard: BuildDispatchGuard, signal: AbortSignal | undefined,
  generate: (send: typeof globalThis.fetch) => Promise<T>): Promise<T> {
  let denial: RuntimeKernelError | undefined;
  const send: typeof globalThis.fetch = async (input, init) => {
    if (denial) throw denial;
    signal?.throwIfAborted();
    const transportSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    transportSignal?.throwIfAborted();
    try {
      await guard.assertActive();
      guard.assertCanDispatch();
    } catch (error) {
      denial = error instanceof DOMException && error.name === "AbortError"
        ? new NativeRunCancelledError()
        : new RuntimeKernelError("workspace_not_executable", "Build checkout verification is unavailable.");
      throw denial;
    }
    signal?.throwIfAborted();
    transportSignal?.throwIfAborted();
    return fetch(input, init);
  };
  try {
    const result = await generate(send);
    if (denial) throw denial;
    return result;
  } catch (error) {
    throw denial ?? error;
  }
}

/**
 * Build LLM gateway and AI service for runtime execution.
 *
 * Uses Postgres-backed stores for provider configuration.
 *
 * @param env - Cloudflare environment
 * @param providerScope - Scope for provider credential store keying
 * @param budgetingComponents - Pre-built pricing/budgeting components from BudgetingFactory
 * @returns { llmRuntimeService, llmGateway }
 * @throws Error if provider validation fails
 */
export function buildLLMGateway(
  env: Env,
  providerScope: ProviderStoreScopeInput,
  activeProviderId: string | undefined,
  budgetingComponents: {
    pricingRegistry: PricingRegistry;
    costLedger: CostLedger;
    costTracker: CostTracker;
    budgetManager: BudgetManager;
    pricingResolver: PricingResolver;
  },
  nativeCredentials: NativeProviderCredentialContext,
  activeModelId?: string,
): {
  bindBuildGuard(guard: BuildDispatchGuard): void;
  llmRuntimeService: LLMRuntimeAIService;
  llmGateway: LLMGateway;
  drainProviderRequests: () => Promise<void>;
} {
  if (!nativeCredentials) throw new Error("Native LLM runtime requires its claimed provider binding");
  const userId = providerScope.userId;
  const workspaceId = providerScope.workspaceId;

  if (!userId || !workspaceId) {
    throw new Error(
      `Invalid provider scope: userId="${userId}", workspaceId="${workspaceId}". Both are required.`,
    );
  }

  const providerConfigService = createProviderConfigService(
    env,
    userId,
    workspaceId,
    providerScope.runId,
    nativeCredentials,
  );
  const selection = providerConfigService.getNativeProviderSelection();
  if (!selection) throw new Error("Native provider selection is unavailable");
  providerConfigService.assertNativeProviderSelection(
    activeProviderId ?? selection.providerId, activeModelId ?? selection.modelId,
  );
  const providerRegistryService = new ProviderRegistryService();
  const aiService = new AIService(env, providerConfigService);
  const providerRequests = new NativeProviderRequests();

  let buildGuard: BuildDispatchGuard | undefined;
  const bindBuildGuard = (guard: BuildDispatchGuard) => {
    if (buildGuard) throw new Error("Build dispatch guard already bound");
    buildGuard = guard;
  };
  // Both the main gateway and the tracked title service use this attempt's
  // transport. Credential resolution and lazy SDK loading precede its fetch.
  const inference: LLMRuntimeAIService = {
    getProvider: () => aiService.getProvider(),
    getDefaultModel: () => aiService.getDefaultModel(),
    generateText: input => buildGuard
      ? guardedGeneration(buildGuard, input.signal, send => aiService.generateText(input, send))
      : aiService.generateText(input),
    generateStructured: input => buildGuard
      ? guardedGeneration(buildGuard, input.abortSignal, send => aiService.generateStructured(input, send))
      : aiService.generateStructured(input),
    createChatStream: input => buildGuard
      ? guardedGeneration(buildGuard, undefined, send => aiService.createChatStream(input, send))
      : aiService.createChatStream(input),
  };
  const llmRuntimeService: LLMRuntimeAIService = {
    ...inference,
    generateText: input => providerRequests.track(() => inference.generateText(input)),
    generateStructured: input => providerRequests.track(() => inference.generateStructured(input)),
  };

  const llmGateway = new LLMGatewayImpl({
    // The gateway owns the full operation, including late cost reconciliation.
    aiService: inference,
    requestOwner: providerRequests,
    budgetPolicy: budgetingComponents.budgetManager,
    costLedger: budgetingComponents.costLedger,
    pricingResolver: budgetingComponents.pricingResolver,
    providerCapabilityResolver: {
      getCapabilities: (providerId: string) =>
        providerRegistryService.getProviderCapabilities(providerId),
      isModelAllowed: (providerId: string, modelId: string) => {
        if (!providerRegistryService.isProviderRegistered(providerId)) {
          return false;
        }
        return modelId.trim().length > 0;
      },
      getExecutionProfile: (providerId: string, modelId: string) =>
        providerRegistryService.getExecutionProfile(providerId, modelId),
    },
  });

  return { bindBuildGuard, llmRuntimeService, llmGateway, drainProviderRequests: () => providerRequests.drain() };
}

function createProviderConfigService(
  env: Env,
  userId: string,
  workspaceId: string,
  scopeKey: string,
  nativeCredentials: NativeProviderCredentialContext,
): ProviderConfigService {
  return createPostgresProviderConfigService(env, userId, workspaceId, scopeKey, nativeCredentials);
}
