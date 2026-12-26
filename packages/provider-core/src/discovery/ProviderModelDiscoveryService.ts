import type {
  BYOKDiscoveredProviderModel,
  BYOKDiscoveredProviderModelsQuery,
  BYOKDiscoveredProviderModelsRefreshResponse,
  BYOKDiscoveredProviderModelsResponse,
  ProviderConnectionConfig,
  ProviderRegistryEntry,
} from "@repo/shared-types";
import type {
  ProviderModelCacheStore,
  ProviderModelCacheRecord,
} from "./ProviderModelCacheStore.js";
import type { ProviderModelCredentialPort, ProviderModelRegistryPort } from "./ports.js";
import { builtinProviderRegistry } from "../registry.js";
import {
  ProviderModelCacheError,
  ProviderModelDiscoveryAuthError,
  ProviderModelDiscoveryApiError,
} from "./errors.js";
import type {
  ProviderModelCatalogPort,
  OpenRouterModelCatalogPort,
} from "./ProviderModelCatalogPort.js";
import { OpenRouterModelCatalogAdapter } from "./adapters/OpenRouterModelCatalogAdapter.js";
import { GoogleModelCatalogAdapter } from "./adapters/GoogleModelCatalogAdapter.js";
import { OpenAICompatibleModelCatalogAdapter } from "./adapters/OpenAICompatibleModelCatalogAdapter.js";
import { OpenCodeGoModelCatalogAdapter } from "./adapters/OpenCodeGoModelCatalogAdapter.js";
import { OpenCodeZenModelCatalogAdapter } from "./adapters/OpenCodeZenModelCatalogAdapter.js";
import { CloudflareAIModelCatalogAdapter } from "./adapters/CloudflareAIModelCatalogAdapter.js";
import {
  buildCloudflareAIRoute,
  resolveCloudflareRuntimeModelId,
  type CloudflareConnectionConfig,
} from "./CloudflareAIRouteBuilder.js";
import { ProviderModelRankingService } from "./ProviderModelRankingService.js";
import { ProviderModelDiscoveryObservability } from "./ProviderModelDiscoveryObservability.js";
import {
  enrichModelFromModelDev,
  listCloudflareAIGatewayModels,
  listRunnableModelDevModels,
  type ModelDevCatalogSource,
} from "./ModelDevCatalog.js";
import type { OpenRouterRecommendationInput } from "./types.js";
import {
  OPENROUTER_DISCOVERY_CATEGORIES,
  type OpenRouterDiscoveryCategory,
} from "./types.js";

// Demand-driven refresh keeps serverless runtimes current without relying on
// background timers. A provider is revalidated on the first request after one
// hour, while the explicit refresh action remains available to users.
const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;
const OPENROUTER_RECOMMENDED_MAX = 10;
const OPENROUTER_TOP_FREE_MAX = 10;
const OPENROUTER_AUTO_MODEL_ID = "openrouter/auto";
const OPENROUTER_AUTO_MODEL_NAME = "Auto (Best Model)";
// Bump whenever tolerant provider normalization changes. The former v1 cache
// could contain only the handful of entries whose nullable fields happened to
// satisfy an overly strict schema.
const OPENROUTER_MANAGE_CATALOG_CACHE_KEY = "openrouter:manage-catalog:v2";
const OPENROUTER_PROGRAMMING_CACHE_KEY = "openrouter:programming";
const OPENROUTER_LEADERBOARD_CACHE_KEY = "openrouter:leaderboard";
const OPENROUTER_FREE_CACHE_KEY = "openrouter:free";

export class ProviderModelDiscoveryService {
  private readonly adapters: Map<string, ProviderModelCatalogPort>;
  private readonly rankingService: ProviderModelRankingService;
  private readonly observability: ProviderModelDiscoveryObservability;
  private readonly registryService: ProviderModelRegistryPort;
  private readonly modelDevCatalogSource: ModelDevCatalogSource | null;

  constructor(
    private readonly cacheStore: ProviderModelCacheStore,
    private readonly credentialService: ProviderModelCredentialPort,
    registryOrAdapters?:
      | ProviderModelRegistryPort
      | Partial<Record<string, ProviderModelCatalogPort>>,
    adaptersOrRanking?:
      | Partial<Record<string, ProviderModelCatalogPort>>
      | ProviderModelRankingService,
    rankingOrObservability?:
      | ProviderModelRankingService
      | ProviderModelDiscoveryObservability,
    maybeObservability?: ProviderModelDiscoveryObservability,
    modelDevCatalogSource?: ModelDevCatalogSource,
  ) {
    const { registryService, adapters, rankingService, observability } =
      resolveConstructorArgs(
        registryOrAdapters,
        adaptersOrRanking,
        rankingOrObservability,
        maybeObservability,
      );

    this.registryService = registryService;
    this.adapters = buildAdapterRegistry(this.registryService, adapters);
    this.rankingService = rankingService;
    this.observability = observability;
    this.modelDevCatalogSource = modelDevCatalogSource ?? null;
  }

  async getOpenRouterModels(
    query: BYOKDiscoveredProviderModelsQuery,
  ): Promise<BYOKDiscoveredProviderModelsResponse> {
    return this.getDiscoveredModels("openrouter", query);
  }

  async refreshOpenRouterModels(): Promise<BYOKDiscoveredProviderModelsRefreshResponse> {
    return this.refreshDiscoveredModels("openrouter");
  }

  async getOpenRouterUserModels(): Promise<BYOKDiscoveredProviderModel[]> {
    const credential = await this.getProviderCredential("openrouter");
    const userInventory = await this.getOpenRouterUserInventory(
      credential.cacheKey,
      credential.apiKey,
    );
    return userInventory.models;
  }

  async enrichModels(
    providerId: string,
    models: BYOKDiscoveredProviderModel[],
  ): Promise<BYOKDiscoveredProviderModel[]> {
    return this.enrichCatalogModels(providerId, models);
  }

  async getDiscoveredModels(
    providerId: string,
    query: BYOKDiscoveredProviderModelsQuery,
  ): Promise<BYOKDiscoveredProviderModelsResponse> {
    const startedAt = Date.now();
    try {
      if (providerId === "openrouter" && query.view === "popular") {
        const response = await this.getOpenRouterRecommendedModels(query);
        this.observability.recordRequest({
          providerId,
          source: response.metadata.source,
          stale: response.metadata.stale,
          success: true,
          latencyMs: Date.now() - startedAt,
        });
        return response;
      }

      if (
        providerId === "openrouter" &&
        query.view === "all" &&
        query.surface === "manage"
      ) {
        const response = await this.getOpenRouterManageModels(query);
        this.observability.recordRequest({
          providerId,
          source: response.metadata.source,
          stale: response.metadata.stale,
          success: true,
          latencyMs: Date.now() - startedAt,
        });
        return response;
      }

      const fullList = await this.getCatalogWithCache(providerId);
      const surfaceModels = filterModelsForSurface(
        fullList.models,
        query.surface,
      );
      const ranked = await this.rankModels(
        providerId,
        query.view,
        surfaceModels,
      );
      const page = toPage(ranked, query.cursor, query.limit);
      const stale =
        fullList.source === "cache" && isExpired(fullList.expiresAt);
      const response: BYOKDiscoveredProviderModelsResponse = {
        providerId,
        view: query.view,
        models: page.models,
        page: {
          limit: query.limit,
          cursor: query.cursor,
          nextCursor: page.nextCursor,
          hasMore: page.nextCursor !== undefined,
        },
        metadata: {
          fetchedAt: fullList.fetchedAt,
          stale,
          source: fullList.source,
          staleReason: fullList.staleReason,
          status: "available",
        },
      };
      this.observability.recordRequest({
        providerId,
        source: response.metadata.source,
        stale: response.metadata.stale,
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return response;
    } catch (error) {
      this.observability.recordRequest({
        providerId,
        source: "provider_api",
        stale: false,
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  async refreshDiscoveredModels(
    providerId: string,
  ): Promise<BYOKDiscoveredProviderModelsRefreshResponse> {
    await this.cacheStore.invalidateModelCache(providerId);
    if (providerId === "openrouter") {
      await this.invalidateCurrentOpenRouterUserInventoryCache();
      await this.invalidateOpenRouterSharedCaches();
    }
    const fresh = await this.fetchAndCacheModels(providerId);
    return {
      providerId,
      refreshedAt: fresh.fetchedAt,
      source: "provider_api",
      cacheInvalidated: true,
      modelsCount: fresh.models.length,
    };
  }

  getObservabilityMetrics() {
    return this.observability.getMetrics();
  }

  getObservabilityAlerts() {
    return this.observability.getAlerts();
  }

  private async rankModels(
    providerId: string,
    view: BYOKDiscoveredProviderModelsQuery["view"],
    models: ProviderModelCacheRecord["models"],
  ) {
    if (view !== "popular") {
      return models;
    }
    const signals = buildDefaultSignals(models.map((model) => model.id));
    const ranked = await this.rankingService.computePopular({
      providerId,
      models,
      signals,
      limit: 50,
    });
    return ranked.models;
  }

  private async rankOpenRouterRecommendations(
    input: OpenRouterRecommendationInput,
  ): Promise<ProviderModelCacheRecord["models"]> {
    const programmingKeys = new Set(
      input.programmingModels.flatMap((model) => getOpenRouterMatchKeys(model)),
    );
    const scored = input.userModels.map((model) => ({
      model,
      score:
        computeOpenRouterRecommendationScore(model) +
        (getOpenRouterMatchKeys(model).some((key) => programmingKeys.has(key))
          ? 25
          : 0),
    }));
    const sorted = scored.sort(compareOpenRouterRecommendationScore);
    const topModels = sorted.slice(0, input.limit).map((s) => s.model);
    const hasAuto = topModels.some(
      (model) => model.id === OPENROUTER_AUTO_MODEL_ID,
    );
    let finalModels: ProviderModelCacheRecord["models"];
    if (!hasAuto) {
      finalModels = [
        {
          id: OPENROUTER_AUTO_MODEL_ID,
          name: OPENROUTER_AUTO_MODEL_NAME,
          providerId: "openrouter",
        },
        ...topModels,
      ].slice(0, input.limit + 1) as ProviderModelCacheRecord["models"];
    } else {
      finalModels = topModels;
    }

    this.observability.recordOpenRouterRecommendation(
      input.userModels.length,
      input.programmingModels.length,
      input.userModels.filter((model) =>
        getOpenRouterMatchKeys(model).some((key) => programmingKeys.has(key)),
      ).length,
      finalModels.length,
      !hasAuto,
    );

    return finalModels;
  }

  private async enrichCatalogModels(
    providerId: string,
    models: ProviderModelCacheRecord["models"],
  ): Promise<ProviderModelCacheRecord["models"]> {
    const catalog = await this.measureStage(providerId, "metadata", () => this.getModelDevCatalog());
    const enriched = models.map((model) =>
      catalog ? enrichModelFromModelDev(catalog, providerId, model) : model,
    );
    if (catalog && providerId === "opencode-zen") {
      const seen = new Set(
        enriched.map((model) => model.id.trim().toLowerCase()),
      );
      for (const model of listRunnableModelDevModels(catalog, providerId)) {
        const key = model.id.trim().toLowerCase();
        if (!seen.has(key)) {
          enriched.push(model);
          seen.add(key);
        }
      }
    }
    return this.applyCloudflareRuntimeRoutes(providerId, enriched);
  }

  private async applyCloudflareRuntimeRoutes(
    providerId: string,
    models: ProviderModelCacheRecord["models"],
  ): Promise<ProviderModelCacheRecord["models"]> {
    if (!isCloudflareProvider(providerId)) {
      return models;
    }
    let config: CloudflareConnectionConfig | undefined;
    try {
      const candidate = (await this.credentialService.resolveCredential(providerId))?.connectionConfig;
      if (isCloudflareConfigForProvider(providerId, candidate)) {
        config = candidate;
      }
    } catch {
      config = undefined;
    }
    return models.map((model) => {
      const next = { ...model };
      delete next.runtimeRoute;
      if (!config) {
        next.availability = "unsupported_transport";
        next.unavailableReason =
          "Cloudflare connection configuration is unavailable.";
        return next;
      }
      next.runtimeRoute = {
        providerId,
        modelId: resolveCloudflareRuntimeModelId(config, model.id),
        transport: "openai-chat-completions",
        endpoint: buildCloudflareAIRoute({
          config,
          modelId: model.id,
          transport: "openai-chat-completions",
        }),
      };
      next.availability = "available";
      delete next.unavailableReason;
      return next;
    });
  }

  private async measureStage<T>(
    providerId: string,
    stage: "cache" | "provider" | "metadata",
    load: () => Promise<T>,
  ): Promise<T> {
    const startedAt = performance.now();
    try {
      return await load();
    } finally {
      this.observability.recordStage(providerId, stage, performance.now() - startedAt);
    }
  }

  private async getModelDevCatalog() {
    return (await this.modelDevCatalogSource?.getCatalog()) ?? null;
  }

  private async getCatalogWithCache(
    providerId: string,
  ): Promise<ProviderModelCacheRecord & { staleReason?: string }> {
    const cached = await this.measureStage(providerId, "cache", () => this.readCache(providerId));
    if (cached && !isExpired(cached.expiresAt)) {
      this.observability.recordCacheHit(providerId);
      return {
        ...cached,
        source: "cache",
        models: await this.enrichCatalogModels(providerId, cached.models),
      };
    }

    try {
      const fresh = await this.fetchAndCacheModels(providerId);
      return fresh;
    } catch (error) {
      this.observability.recordAdapterFailure(
        providerId,
        toDiscoveryErrorCode(error),
      );
      if (cached) {
        return {
          ...cached,
          source: "cache",
          staleReason: "provider_api_unavailable",
          models: await this.enrichCatalogModels(providerId, cached.models),
        };
      }
      throw error;
    }
  }

  private async getOpenRouterRecommendedModels(
    query: BYOKDiscoveredProviderModelsQuery,
  ): Promise<BYOKDiscoveredProviderModelsResponse> {
    const inventory = await this.getCatalogWithCache("openrouter");
    const programmingModels = await this.getOptionalOpenRouterModels(() =>
      this.getOpenRouterProgrammingModels(),
    );
    const ranked = await this.rankOpenRouterRecommendations({
      userModels: inventory.models,
      programmingModels,
      limit: Math.max(query.limit, OPENROUTER_RECOMMENDED_MAX),
    });
    const page = toPage(ranked, query.cursor, query.limit);
    return {
      providerId: "openrouter",
      view: query.view,
      models: page.models,
      page: {
        limit: query.limit,
        cursor: query.cursor,
        nextCursor: page.nextCursor,
        hasMore: page.nextCursor !== undefined,
      },
      metadata: {
        fetchedAt: inventory.fetchedAt,
        stale: inventory.source === "cache" && isExpired(inventory.expiresAt),
        source: inventory.source,
        status: "available",
      },
    };
  }

  private async getOpenRouterManageModels(
    query: BYOKDiscoveredProviderModelsQuery,
  ): Promise<BYOKDiscoveredProviderModelsResponse> {
    const inventory = await this.getOpenRouterManagementCatalog();
    const categoryFetches = OPENROUTER_DISCOVERY_CATEGORIES.map(
      async (category) =>
        [
          category,
          await this.getOptionalOpenRouterModels(() =>
            this.getOpenRouterCategoryModels(category),
          ),
        ] as const,
    );
    const [leaderboardModels, freeModels, categoryEntries] = await Promise.all([
      this.getOptionalOpenRouterModels(() =>
        this.getOpenRouterLeaderboardModels(),
      ),
      this.getOptionalOpenRouterModels(() => this.getOpenRouterFreeModels()),
      Promise.all(categoryFetches),
    ]);
    const categoryMap = new Map(categoryEntries);

    const ordered = buildOpenRouterManageModels({
      userModels: inventory.models,
      leaderboardModels,
      programmingModels: categoryMap.get("programming") ?? [],
      technologyModels: categoryMap.get("technology") ?? [],
      scienceModels: categoryMap.get("science") ?? [],
      academiaModels: categoryMap.get("academia") ?? [],
      freeModels,
      // Management is paginated by the client. Build the complete ordered
      // inventory so pages after the first 150 remain discoverable.
      limit: Number.MAX_SAFE_INTEGER,
    });

    const page = toPage(ordered, query.cursor, query.limit);
    return {
      providerId: "openrouter",
      view: query.view,
      models: page.models,
      page: {
        limit: query.limit,
        cursor: query.cursor,
        nextCursor: page.nextCursor,
        hasMore: page.nextCursor !== undefined,
      },
      metadata: {
        fetchedAt: inventory.fetchedAt,
        stale: inventory.source === "cache" && isExpired(inventory.expiresAt),
        source: inventory.source,
        status: "available",
      },
    };
  }

  private async getOpenRouterManagementCatalog(): Promise<
    ProviderModelCacheRecord & { staleReason?: string }
  > {
    // Management has its own versioned cache namespace. This prevents a
    // recommended/text-only inventory from becoming the source of truth for
    // the complete public all-modality catalog.
    const credential = await this.getProviderCredential("openrouter");
    return this.getOpenRouterSharedCatalog(
      OPENROUTER_MANAGE_CATALOG_CACHE_KEY,
      async (adapter) =>
        adapter.fetchAll("openrouter", {
          apiKey: credential.apiKey,
          connectionConfig: credential.connectionConfig,
          outputModalities: "all",
        }),
    );
  }

  private async fetchAndCacheModels(
    providerId: string,
  ): Promise<ProviderModelCacheRecord> {
    let apiKey: string | null = null;
    let connectionConfig: ProviderConnectionConfig | undefined;
    try {
      const credential = await this.credentialService.resolveCredential(providerId);
      apiKey = credential?.apiKey ?? null;
      connectionConfig = credential?.connectionConfig;
    } catch {
      throw new ProviderModelDiscoveryAuthError(
        `Failed to read ${providerId} credentials for model discovery. Reconnect this provider and retry.`,
      );
    }
    if (!apiKey) {
      throw new ProviderModelDiscoveryAuthError(
        `${providerId} credentials are not connected for model discovery.`,
      );
    }
    let discoveredModels: BYOKDiscoveredProviderModel[];
    if (providerId === "cloudflare-ai-gateway") {
      const catalog = await this.measureStage(providerId, "metadata", () => this.getModelDevCatalog());
      if (!catalog) {
        throw new ProviderModelCacheError(
          "Cloudflare AI Gateway model catalog is unavailable.",
        );
      }
      discoveredModels = listCloudflareAIGatewayModels(catalog);
    } else {
      const adapter = this.adapters.get(providerId);
      if (!adapter) {
        throw new ProviderModelCacheError(
          `No discovery adapter is registered for provider "${providerId}".`,
        );
      }
      discoveredModels = await this.measureStage(providerId, "provider", () => adapter.fetchAll(providerId, {
        apiKey,
        connectionConfig,
        // Keep the canonical cached inventory complete. Picker responses are
        // narrowed to text-output models below, while management must be able
        // to discover image/audio models as well.
        ...(providerId === "openrouter"
          ? { outputModalities: "all" as const }
          : {}),
      }));
    }
    // Persist the canonical enriched model record, not the sparse provider
    // inventory. Subsequent picker loads can then render context, pricing, and
    // reasoning metadata immediately without waiting for another catalog
    // request in a fresh worker isolate.
    const models = await this.enrichCatalogModels(providerId, discoveredModels);
    const fetchedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + MODEL_CACHE_TTL_MS).toISOString();
    const record: ProviderModelCacheRecord = {
      providerId,
      models: stripCloudflareRuntimeRoutes(providerId, models),
      fetchedAt,
      expiresAt,
      source: "provider_api",
    };
    await this.cacheStore.setModelCache(record);
    return { ...record, models };
  }

  private async getOpenRouterProgrammingModels(): Promise<
    BYOKDiscoveredProviderModel[]
  > {
    return this.getOpenRouterSharedModels(
      OPENROUTER_PROGRAMMING_CACHE_KEY,
      async (adapter) => adapter.fetchProgrammingModels("openrouter"),
    );
  }

  private async getOptionalOpenRouterModels(
    loader: () => Promise<BYOKDiscoveredProviderModel[]>,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    try {
      return await loader();
    } catch (error) {
      this.observability.recordAdapterFailure(
        "openrouter",
        toDiscoveryErrorCode(error),
      );
      return [];
    }
  }

  private async getOpenRouterCategoryModels(
    category: OpenRouterDiscoveryCategory,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    return this.getOpenRouterSharedModels(
      buildOpenRouterCategoryCacheKey(category),
      async (adapter) => adapter.fetchCategoryModels("openrouter", category),
    );
  }

  private async getOpenRouterLeaderboardModels(): Promise<
    BYOKDiscoveredProviderModel[]
  > {
    return this.getOpenRouterSharedModels(
      OPENROUTER_LEADERBOARD_CACHE_KEY,
      async (adapter) => adapter.fetchLeaderboardModels("openrouter"),
    );
  }

  private async getOpenRouterFreeModels(): Promise<
    BYOKDiscoveredProviderModel[]
  > {
    return this.getOpenRouterSharedModels(
      OPENROUTER_FREE_CACHE_KEY,
      async (adapter) => adapter.fetchFreeModels("openrouter"),
    );
  }

  private async getOpenRouterSharedModels(
    cacheKey: string,
    loader: (
      adapter: OpenRouterModelCatalogPort,
    ) => Promise<BYOKDiscoveredProviderModel[]>,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    const record = await this.getOpenRouterSharedCatalog(cacheKey, loader);
    return record.models;
  }

  private async getOpenRouterSharedCatalog(
    cacheKey: string,
    loader: (
      adapter: OpenRouterModelCatalogPort,
    ) => Promise<BYOKDiscoveredProviderModel[]>,
  ): Promise<ProviderModelCacheRecord> {
    const cached = await this.measureStage("openrouter", "cache", () => this.readCache(cacheKey));
    if (cached && !isExpired(cached.expiresAt)) {
      this.observability.recordCacheHit(cacheKey);
      return {
        ...cached,
        source: "cache",
        models: await this.enrichCatalogModels("openrouter", cached.models),
      };
    }

    const adapter = this.getOpenRouterAdapter();
    const models = await this.measureStage("openrouter", "provider", () => loader(adapter));
    const fetchedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + MODEL_CACHE_TTL_MS).toISOString();
    const record: ProviderModelCacheRecord = {
      providerId: cacheKey,
      models,
      fetchedAt,
      expiresAt,
      source: "provider_api",
    };
    await this.cacheStore.setModelCache(record);
    return {
      ...record,
      models: await this.enrichCatalogModels("openrouter", record.models),
    };
  }

  private async getOpenRouterUserInventory(
    cacheKey: string,
    apiKey: string,
  ): Promise<ProviderModelCacheRecord> {
    const cached = await this.measureStage("openrouter", "cache", () => this.readUserCache({
      providerId: "openrouter",
      credentialId: cacheKey,
    }));
    if (cached) {
      this.observability.recordCacheHit("openrouter");
      return {
        ...cached,
        source: "cache",
        models: await this.enrichCatalogModels("openrouter", cached.models),
      };
    }

    const adapter = this.getOpenRouterAdapter();
    const models = await this.measureStage("openrouter", "provider", () => adapter.fetchUserModels("openrouter", { apiKey }));
    const fetchedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + MODEL_CACHE_TTL_MS).toISOString();
    const record: ProviderModelCacheRecord = {
      providerId: "openrouter",
      models,
      fetchedAt,
      expiresAt,
      source: "provider_api",
    };
    await this.cacheStore.setUserModelCache(
      { providerId: "openrouter", credentialId: cacheKey },
      record,
    );
    return {
      ...record,
      models: await this.enrichCatalogModels("openrouter", record.models),
    };
  }

  private async invalidateCurrentOpenRouterUserInventoryCache(): Promise<void> {
    try {
      const credential = await this.getProviderCredential("openrouter");
      await this.cacheStore.invalidateUserModelCache({
        providerId: "openrouter",
        credentialId: credential.cacheKey,
      });
    } catch (error) {
      if (error instanceof ProviderModelDiscoveryAuthError) {
        return;
      }
      throw error;
    }
  }

  private async invalidateOpenRouterSharedCaches(): Promise<void> {
    const cacheKeys = [
      OPENROUTER_MANAGE_CATALOG_CACHE_KEY,
      OPENROUTER_PROGRAMMING_CACHE_KEY,
      OPENROUTER_LEADERBOARD_CACHE_KEY,
      OPENROUTER_FREE_CACHE_KEY,
      ...OPENROUTER_DISCOVERY_CATEGORIES.map(buildOpenRouterCategoryCacheKey),
    ];

    await Promise.all(
      cacheKeys.map((cacheKey) =>
        this.cacheStore.invalidateModelCache(cacheKey),
      ),
    );
  }

  private async getProviderCredential(providerId: string): Promise<{
    apiKey: string;
    cacheKey: string;
    connectionConfig?: ProviderConnectionConfig;
  }> {
    let apiKey: string | null = null;
    let connectionConfig: ProviderConnectionConfig | undefined;
    try {
      const credential = await this.credentialService.resolveCredential(providerId);
      apiKey = credential?.apiKey ?? null;
      connectionConfig = credential?.connectionConfig;
    } catch {
      throw new ProviderModelDiscoveryAuthError(
        `Failed to read ${providerId} credentials for model discovery. Reconnect this provider and retry.`,
      );
    }
    if (!apiKey) {
      throw new ProviderModelDiscoveryAuthError(
        `${providerId} credentials are not connected for model discovery.`,
      );
    }
    return {
      apiKey,
      cacheKey: await buildCredentialCacheKey(providerId, apiKey),
      connectionConfig,
    };
  }

  private getOpenRouterAdapter(): OpenRouterModelCatalogPort {
    const adapter = this.adapters.get("openrouter");
    if (
      !adapter ||
      typeof (adapter as OpenRouterModelCatalogPort).fetchUserModels !==
        "function"
    ) {
      throw new ProviderModelCacheError(
        "OpenRouter adapter does not support recommendation discovery.",
      );
    }
    return adapter as OpenRouterModelCatalogPort;
  }

  private async readCache(
    providerId: string,
  ): Promise<ProviderModelCacheRecord | null> {
    try {
      return await this.cacheStore.getModelCache(providerId);
    } catch (error) {
      throw new ProviderModelCacheError(
        toErrorMessage(error, "Failed to read provider model cache."),
      );
    }
  }

  private async readUserCache(key: {
    providerId: string;
    credentialId: string;
  }): Promise<ProviderModelCacheRecord | null> {
    try {
      return await this.cacheStore.getUserModelCache(key);
    } catch (error) {
      throw new ProviderModelCacheError(
        toErrorMessage(
          error,
          "Failed to read user-scoped provider model cache.",
        ),
      );
    }
  }
}

function resolveConstructorArgs(
  registryOrAdapters:
    | ProviderModelRegistryPort
    | Partial<Record<string, ProviderModelCatalogPort>>
    | undefined,
  adaptersOrRanking:
    | Partial<Record<string, ProviderModelCatalogPort>>
    | ProviderModelRankingService
    | undefined,
  rankingOrObservability:
    | ProviderModelRankingService
    | ProviderModelDiscoveryObservability
    | undefined,
  maybeObservability: ProviderModelDiscoveryObservability | undefined,
): {
  registryService: ProviderModelRegistryPort;
  adapters: Partial<Record<string, ProviderModelCatalogPort>>;
  rankingService: ProviderModelRankingService;
  observability: ProviderModelDiscoveryObservability;
} {
  const defaultRegistry = builtinProviderRegistry;
  const defaultRanking = new ProviderModelRankingService();
  const defaultObservability = new ProviderModelDiscoveryObservability();

  if (isRegistryPort(registryOrAdapters)) {
    return {
      registryService: registryOrAdapters,
      adapters:
        !adaptersOrRanking ||
        adaptersOrRanking instanceof ProviderModelRankingService
          ? {}
          : adaptersOrRanking,
      rankingService:
        adaptersOrRanking instanceof ProviderModelRankingService
          ? adaptersOrRanking
          : rankingOrObservability instanceof ProviderModelRankingService
            ? rankingOrObservability
            : defaultRanking,
      observability:
        rankingOrObservability instanceof ProviderModelDiscoveryObservability
          ? rankingOrObservability
          : (maybeObservability ?? defaultObservability),
    };
  }

  return {
    registryService: defaultRegistry,
    adapters: registryOrAdapters ?? {},
    rankingService:
      adaptersOrRanking instanceof ProviderModelRankingService
        ? adaptersOrRanking
        : rankingOrObservability instanceof ProviderModelRankingService
          ? rankingOrObservability
          : defaultRanking,
    observability:
      rankingOrObservability instanceof ProviderModelDiscoveryObservability
        ? rankingOrObservability
        : (maybeObservability ?? defaultObservability),
  };
}

function isRegistryPort(
  value: ProviderModelRegistryPort | Partial<Record<string, ProviderModelCatalogPort>> | undefined,
): value is ProviderModelRegistryPort {
  return typeof value?.listProviders === "function" && typeof value?.getProvider === "function";
}

function buildAdapterRegistry(
  registryService: ProviderModelRegistryPort,
  provided: Partial<Record<string, ProviderModelCatalogPort>>,
): Map<string, ProviderModelCatalogPort> {
  const adapters = new Map<string, ProviderModelCatalogPort>();
  for (const provider of registryService.listProviders()) {
    const adapter =
      provided[provider.providerId] ?? createAdapterForProvider(provider);
    if (!adapter) {
      continue;
    }
    adapters.set(provider.providerId, adapter);
  }
  return adapters;
}

function createAdapterForProvider(
  provider: ProviderRegistryEntry,
): ProviderModelCatalogPort | undefined {
  if (provider.providerId === "openrouter") {
    return new OpenRouterModelCatalogAdapter();
  }

  if (provider.providerId === "opencode-go") {
    return new OpenCodeGoModelCatalogAdapter();
  }

  if (provider.providerId === "opencode-zen") {
    return new OpenCodeZenModelCatalogAdapter();
  }

  if (
    provider.providerId === "cloudflare-ai" ||
    provider.providerId === "cloudflare-workers-ai"
  ) {
    return new CloudflareAIModelCatalogAdapter();
  }

  if (provider.adapterFamily === "google-native") {
    return new GoogleModelCatalogAdapter();
  }

  if (provider.adapterFamily === "openai-compatible") {
    const endpoint =
      provider.modelsEndpoint ??
      (provider.baseUrl
        ? `${provider.baseUrl.replace(/\/$/, "")}/models`
        : undefined);
    if (!endpoint) {
      return undefined;
    }
    return new OpenAICompatibleModelCatalogAdapter(
      provider.providerId,
      endpoint,
    );
  }

  return undefined;
}

function isCloudflareProvider(providerId: string): boolean {
  return (
    providerId === "cloudflare-ai" ||
    providerId === "cloudflare-workers-ai" ||
    providerId === "cloudflare-ai-gateway"
  );
}

function isCloudflareConfigForProvider(
  providerId: string,
  config: ProviderConnectionConfig | undefined,
): config is CloudflareConnectionConfig {
  if (providerId === "cloudflare-workers-ai") {
    return config?.providerId === "cloudflare-workers-ai";
  }
  if (providerId === "cloudflare-ai-gateway") {
    return config?.providerId === "cloudflare-ai-gateway";
  }
  return config?.providerId === "cloudflare-ai";
}

function stripCloudflareRuntimeRoutes(
  providerId: string,
  models: ProviderModelCacheRecord["models"],
): ProviderModelCacheRecord["models"] {
  if (!isCloudflareProvider(providerId)) {
    return models;
  }
  return models.map((model) => {
    const next = { ...model };
    delete next.runtimeRoute;
    return next;
  });
}

function filterModelsForSurface(
  models: ProviderModelCacheRecord["models"],
  surface: BYOKDiscoveredProviderModelsQuery["surface"],
): ProviderModelCacheRecord["models"] {
  if (surface === "manage") {
    return models;
  }
  return models.filter((model) => {
    const availability = model.availability ?? "available";
    if (availability !== "available") {
      return false;
    }
    // OpenRouter's picker intentionally remains text-output only. Unknown
    // modality metadata is retained for compatibility with older responses.
    if (model.providerId === "openrouter") {
      return model.outputModalities?.text !== false;
    }
    return true;
  });
}

function buildDefaultSignals(modelIds: string[]) {
  const signalMap: Record<string, number> = {};
  for (const modelId of modelIds) {
    signalMap[modelId] = 0;
  }
  return {
    modelSelectionFrequency: { ...signalMap },
    successfulRunFrequency: { ...signalMap },
    providerDeclaredBoost: { ...signalMap },
    capabilityFit: { ...signalMap },
    costEfficiency: { ...signalMap },
  };
}

function toPage(
  models: ProviderModelCacheRecord["models"],
  cursor: string | undefined,
  limit: number,
) {
  const offset = parseCursor(cursor);
  const nextOffset = offset + limit;
  return {
    models: models.slice(offset, nextOffset),
    nextCursor: nextOffset < models.length ? String(nextOffset) : undefined,
  };
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderModelDiscoveryApiError(
      `Invalid cursor "${cursor}" for model discovery.`,
      { status: 400, retryable: false },
    );
  }
  return parsed;
}

function isExpired(expiresAt: string): boolean {
  return new Date(expiresAt).getTime() <= Date.now();
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function toDiscoveryErrorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return "UNKNOWN";
}

function computeOpenRouterRecommendationScore(
  model: ProviderModelCacheRecord["models"][number],
): number {
  let score = 0;
  const caps = model.capabilities;

  if (caps?.supportsTools) {
    score += 30;
  }
  if (caps?.supportsStructuredOutputs) {
    score += 20;
  }
  if (caps?.supportsReasoning) {
    score += 15;
  }
  if ((model.contextWindow ?? 0) >= 128_000) {
    score += 10;
  } else if ((model.contextWindow ?? 0) >= 32_000) {
    score += 5;
  }

  const inputCost = model.pricing?.inputPer1M ?? Number.POSITIVE_INFINITY;
  if (Number.isFinite(inputCost)) {
    if (inputCost <= 1) {
      score += 10;
    } else if (inputCost <= 3) {
      score += 5;
    } else if (inputCost >= 15) {
      score -= 10;
    }
  }

  if (model.outputModalities?.text) {
    score += 5;
  }

  if (model.expirationDate) {
    const expDate = new Date(model.expirationDate);
    const daysUntilExpiry =
      (expDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
    if (daysUntilExpiry < 30) {
      score -= 20;
    }
  }

  if (model.id.includes(":free")) {
    score -= 15;
  }

  return score;
}

function compareOpenRouterRecommendationScore(
  a: { model: ProviderModelCacheRecord["models"][number]; score: number },
  b: { model: ProviderModelCacheRecord["models"][number]; score: number },
): number {
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  return a.model.id.localeCompare(b.model.id);
}

function getOpenRouterMatchKeys(model: BYOKDiscoveredProviderModel): string[] {
  const keys = [model.id.trim().toLowerCase()];
  if (model.canonicalSlug) {
    keys.push(model.canonicalSlug.trim().toLowerCase());
  }
  return Array.from(new Set(keys));
}

function buildOpenRouterCategoryCacheKey(
  category: OpenRouterDiscoveryCategory,
): string {
  return `openrouter:${category}`;
}

async function buildCredentialCacheKey(
  providerId: string,
  apiKey: string,
): Promise<string> {
  const raw = new TextEncoder().encode(`${providerId}:${apiKey}`);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  const hash = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${providerId}:${hash}`;
}

function buildOpenRouterManageModels(input: {
  userModels: BYOKDiscoveredProviderModel[];
  leaderboardModels: BYOKDiscoveredProviderModel[];
  programmingModels: BYOKDiscoveredProviderModel[];
  technologyModels: BYOKDiscoveredProviderModel[];
  scienceModels: BYOKDiscoveredProviderModel[];
  academiaModels: BYOKDiscoveredProviderModel[];
  freeModels: BYOKDiscoveredProviderModel[];
  limit: number;
}): BYOKDiscoveredProviderModel[] {
  const userIndex = buildOpenRouterUserInventoryIndex(input.userModels);
  const ordered: BYOKDiscoveredProviderModel[] = [];
  const seen = new Set<string>();

  const addModels = (
    models: BYOKDiscoveredProviderModel[],
    limit?: number,
  ): void => {
    let added = 0;
    for (const model of models) {
      // Management is a provider catalog, not a projection of the user's
      // currently enabled models. Keep enriched user-inventory metadata when
      // a discovery source identifies the same model, but retain catalog
      // candidates that are not in /models/user so the full coding/category
      // inventory remains discoverable.
      const matched =
        model.id === OPENROUTER_AUTO_MODEL_ID
          ? model
          : resolveOpenRouterInventoryModel(userIndex, model) ?? model;
      const dedupeKey = buildOpenRouterDedupeKey(matched);
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      ordered.push(matched);
      added += 1;
      if (limit !== undefined && added >= limit) {
        return;
      }
      if (ordered.length >= input.limit) {
        return;
      }
    }
  };

  addModels([
    {
      id: OPENROUTER_AUTO_MODEL_ID,
      name: OPENROUTER_AUTO_MODEL_NAME,
      providerId: "openrouter",
    },
  ]);
  addModels(input.leaderboardModels);
  addModels(input.programmingModels);
  addModels(input.technologyModels);
  addModels(input.scienceModels);
  addModels(input.academiaModels);
  addModels(input.freeModels, OPENROUTER_TOP_FREE_MAX);
  addModels(sortOpenRouterInventoryTail(input.userModels));

  return ordered.slice(0, input.limit);
}

function buildOpenRouterUserInventoryIndex(
  models: BYOKDiscoveredProviderModel[],
): Map<string, BYOKDiscoveredProviderModel> {
  const index = new Map<string, BYOKDiscoveredProviderModel>();
  for (const model of models) {
    for (const key of getOpenRouterMatchKeys(model)) {
      index.set(key, model);
    }
  }
  return index;
}

function resolveOpenRouterInventoryModel(
  userIndex: Map<string, BYOKDiscoveredProviderModel>,
  candidate: BYOKDiscoveredProviderModel,
): BYOKDiscoveredProviderModel | null {
  for (const key of getOpenRouterMatchKeys(candidate)) {
    const matched = userIndex.get(key);
    if (matched) {
      return matched;
    }
  }
  return null;
}

function buildOpenRouterDedupeKey(model: BYOKDiscoveredProviderModel): string {
  if (model.id) {
    return `id:${model.id.trim().toLowerCase()}`;
  }
  if (model.canonicalSlug) {
    return `slug:${model.canonicalSlug.trim().toLowerCase()}`;
  }
  return `name:${model.providerId}:${model.name.trim().toLowerCase()}`;
}

function sortOpenRouterInventoryTail(
  models: BYOKDiscoveredProviderModel[],
): BYOKDiscoveredProviderModel[] {
  return [...models]
    .map((model) => ({
      model,
      score: computeOpenRouterRecommendationScore(model),
    }))
    .sort(compareOpenRouterRecommendationScore)
    .map((item) => item.model);
}
