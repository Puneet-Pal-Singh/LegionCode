/**
 * Provider Config Service
 *
 * Facade for provider configuration and credential management.
 *
 * Uses focused, single-responsibility stores:
 * - CredentialStore: Credential operations
 * - PreferenceStore: Preference operations
 * - ProviderAuditLog: Audit logging
 * - ProviderQuotaStore: Axis quota tracking
 */

import type { Env } from "../../types/ai";
import type {
  BYOKConnectResponse,
  BYOKDiscoveredProviderModel,
  BYOKDiscoveredProviderModelsQuery,
  BYOKDiscoveredProviderModelsRefreshResponse,
  BYOKDiscoveredProviderModelsResponse,
  BYOKDisconnectRequest,
  BYOKPreferences,
  BYOKPreferencesPatch,
  BYOKValidateRequest,
  BYOKValidateResponse,
  ProviderCatalogResponse,
  ProviderConnection,
  ProviderConnectionConfig,
  ProviderConnectionsResponse,
  ProviderId,
  ProviderRegistryEntry,
} from "@repo/shared-types";
import {
  BYOKDisconnectRequestSchema,
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
  ProviderIdSchema,
} from "@repo/shared-types";
import type { CredentialStore } from "./stores/CredentialStore";
import type { PreferenceStore } from "./stores/PreferenceStore";
import type { ProviderAuditLog } from "./stores/ProviderAuditLog";
import type { ProviderQuotaStore } from "./stores/ProviderQuotaStore";
import { CloudCredentialVault } from "./CloudCredentialVault";
import { ProviderCredentialService } from "./ProviderCredentialService";
import { ProviderConnectionService } from "./ProviderConnectionService";
import { ProviderRegistryService } from "./ProviderRegistryService";
import { AXIS_DAILY_LIMIT, AXIS_PROVIDER_ID, getAxisDiscoveredModels } from "./axis";
import {
  HttpModelDevCatalogSource,
  ProviderCatalogService,
  ProviderModelDiscoveryService,
  type ProviderModelCacheStore,
} from "@repo/provider-core/discovery";
import { isDomainError, ValidationError } from "../../domain/errors";
import { HostedProviderConnectRequestSchema, type HostedProviderConnectRequest } from "../../schemas/provider";
import type { NativeProviderCredentialResolver } from "./NativeProviderCredentialResolver";
import type { NativeAxisCredentialMaterial } from "./NativeAxisCredentialMaterial";

export interface ProviderConfigServiceOptions {
  env: Env;
  userId: string;
  workspaceId: string;
  credentialStore: CredentialStore;
  preferenceStore: PreferenceStore;
  modelCacheStore: ProviderModelCacheStore;
  auditLog: ProviderAuditLog;
  quotaStore: ProviderQuotaStore;
  ensureReady?: () => Promise<void>;
  nativeCredentialResolver?: NativeProviderCredentialResolver;
}

export class ProviderConfigService {
  private readonly nativeCredentialResolver: NativeProviderCredentialResolver | undefined;
  private credentialVault: CloudCredentialVault;
  private credentialService: ProviderCredentialService;
  private registryService: ProviderRegistryService;
  private catalogService: ProviderCatalogService | null = null;
  private modelDiscoveryService: ProviderModelDiscoveryService | null =
    null;
  private connectionService: ProviderConnectionService;
  private storageReadyPromise: Promise<void> | null = null;

  constructor(private options: ProviderConfigServiceOptions) {
    this.nativeCredentialResolver = options.nativeCredentialResolver;
    this.registryService = new ProviderRegistryService();
    this.credentialVault = new CloudCredentialVault(
      options.credentialStore,
      options.userId,
      async (providerId) => {
        const preferences = await options.preferenceStore.getPreferences();
        return preferences.defaultProviderId === providerId
          ? preferences.defaultCredentialId
          : undefined;
      },
      async (input, consent) => {
        await options.credentialStore.reconnectCredential(input, options.preferenceStore, consent);
      },
    );
    this.credentialService = new ProviderCredentialService(
      options.env,
      this.credentialVault,
      this.registryService,
    );
    this.connectionService = new ProviderConnectionService(
      this.credentialService,
      this.registryService,
    );
  }

  async getCatalog(): Promise<ProviderCatalogResponse> {
    await this.ensureStorageReady();
    return this.getCatalogService().getCatalog();
  }

  /** Submission metadata lookup: no provider API, credentials or catalog enrichment. */
  async getCachedModel(providerId: string, modelId: string): Promise<BYOKDiscoveredProviderModel | null> {
    await this.ensureStorageReady();
    const selected = ProviderIdSchema.parse(providerId);
    if (selected === AXIS_PROVIDER_ID)
      return getAxisDiscoveredModels().find(model => model.id === modelId) ?? null;
    const cached = await this.options.modelCacheStore.getModelCache(selected);
    if (!cached || cached.providerId !== selected || Date.parse(cached.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(cached.expiresAt))) return null;
    const model = cached.models.find(model => model.id === modelId);
    return model ? this.projectReasoningOptions(model) : null;
  }

  async writerAdmission(providerId: ProviderId): Promise<string | undefined> {
    await this.ensureStorageReady();
    return this.connectionService.admissionFor(providerId);
  }

  async getConnections(): Promise<ProviderConnectionsResponse> {
    await this.ensureStorageReady();
    const connections = await this.connectionService.getConnections();
    return { connections };
  }

  async connect(request: HostedProviderConnectRequest): Promise<BYOKConnectResponse> {
    request = HostedProviderConnectRequestSchema.parse(request);
    if (request.cloudStorageConsent !== CLOUD_PROVIDER_KEY_STORAGE_CONSENT) {
      throw new ValidationError(
        "Accept encrypted storage before saving a provider key for cloud runs.",
        "VALIDATION_ERROR",
      );
    }
    await this.ensureStorageReady();
    let response: BYOKConnectResponse;
    try {
      response = await this.credentialService.connect(request, request.cloudStorageConsent);
    } catch (error) {
      await this.reportConnectFailure(request.providerId, toErrorCode(error));
      throw error;
    }
    if (response.status === "failed") await this.reportConnectFailure(request.providerId);
    return response;
  }

  private async reportConnectFailure(providerId: ProviderId, errorCode?: string): Promise<void> {
    try {
      await this.options.auditLog.appendAuditEvent({
        eventType: "connect",
        status: "failure",
        providerId,
        errorCode,
      });
    } catch {
      console.warn("[provider/credential] Could not record failed Connect audit", { providerId });
    }
  }

  async validate(request: BYOKValidateRequest): Promise<BYOKValidateResponse> {
    await this.ensureStorageReady();
    try {
      const response = await this.credentialService.validate(request);
      await this.options.auditLog.appendAuditEvent({
        eventType: "validate",
        status: response.status === "valid" ? "success" : "failure",
        providerId: request.providerId,
        validationMode: response.validationMode,
      });
      return response;
    } catch (error) {
      await this.options.auditLog.appendAuditEvent({
        eventType: "validate",
        status: "failure",
        providerId: request.providerId,
        validationMode: request.mode,
        errorCode: toErrorCode(error),
        message: toErrorMessage(error),
      });
      throw error;
    }
  }

  async disconnect(
    request: BYOKDisconnectRequest,
  ): Promise<{ status: "disconnected"; providerId: ProviderId }> {
    request = BYOKDisconnectRequestSchema.parse(request);
    await this.ensureStorageReady();
    try {
      const response = await this.credentialService.disconnect(request);
      await this.options.auditLog.appendAuditEvent({
        eventType: "disconnect",
        status: "success",
        providerId: request.providerId,
      });
      return response;
    } catch (error) {
      await this.options.auditLog.appendAuditEvent({
        eventType: "disconnect",
        status: "failure",
        providerId: request.providerId,
        errorCode: toErrorCode(error),
        message: toErrorMessage(error),
      });
      throw error;
    }
  }

  async getPreferences(): Promise<BYOKPreferences> {
    await this.ensureStorageReady();
    return this.options.preferenceStore.getPreferences();
  }

  async updatePreferences(
    patch: BYOKPreferencesPatch,
  ): Promise<BYOKPreferences> {
    await this.ensureStorageReady();
    try {
      const response =
        await this.options.preferenceStore.updatePreferences(patch);
      await this.options.auditLog.appendAuditEvent({
        eventType: "preferences",
        status: "success",
        providerId: patch.defaultProviderId,
      });
      return response;
    } catch (error) {
      await this.options.auditLog.appendAuditEvent({
        eventType: "preferences",
        status: "failure",
        providerId: patch.defaultProviderId,
        errorCode: toErrorCode(error),
        message: toErrorMessage(error),
      });
      throw error;
    }
  }

  async setCredentialLabel(
    credentialId: string,
    label: string,
  ): Promise<BYOKPreferences> {
    await this.ensureStorageReady();
    try {
      await this.options.preferenceStore.setCredentialLabel(
        credentialId,
        label,
      );
      return await this.options.preferenceStore.getPreferences();
    } catch (error) {
      throw error;
    }
  }

  async deleteCredentialLabel(credentialId: string): Promise<BYOKPreferences> {
    await this.ensureStorageReady();
    try {
      await this.options.preferenceStore.deleteCredentialLabel(credentialId);
      return await this.options.preferenceStore.getPreferences();
    } catch (error) {
      throw error;
    }
  }

  async getStatus(): Promise<ProviderConnection[]> {
    await this.ensureStorageReady();
    return this.connectionService.getStatus();
  }

  async getDiscoveredModels(
    providerId: ProviderId,
    query: BYOKDiscoveredProviderModelsQuery,
  ): Promise<BYOKDiscoveredProviderModelsResponse> {
    await this.ensureStorageReady();
    const response = await this.getCatalogService().getDiscoveredModels(providerId, query);
    return { ...response, models: response.models.map((model) => this.projectReasoningOptions(model)) };
  }

  private projectReasoningOptions(model: BYOKDiscoveredProviderModel): BYOKDiscoveredProviderModel {
    const { capabilities } = model;
    if (!capabilities?.reasoningEfforts) return model;

    const transport = model.runtimeRoute?.transport;
    const adapterFamily = transport === undefined
      ? this.registryService.getProvider(model.providerId)?.adapterFamily
      : undefined;
    const supportsEffort = transport === undefined
      ? adapterFamily !== "anthropic-native" && adapterFamily !== "google-native"
      : transport === "openai-responses" || transport === "openai-chat-completions";
    if (supportsEffort) return model;

    return { ...model, capabilities: { ...capabilities, reasoningEfforts: undefined } };
  }

  async refreshDiscoveredModels(
    providerId: ProviderId,
  ): Promise<BYOKDiscoveredProviderModelsRefreshResponse> {
    await this.ensureStorageReady();
    return this.getCatalogService().refreshDiscoveredModels(providerId);
  }

  async resolveCredential(providerId: ProviderId): Promise<{
    apiKey: string;
    connectionConfig?: ProviderConnectionConfig;
  } | null> {
    await this.ensureStorageReady();
    if (this.nativeCredentialResolver) {
      return this.nativeCredentialResolver.resolveCredential(providerId);
    }
    return this.credentialService.resolveCredential(providerId);
  }

  async getApiKey(providerId: ProviderId): Promise<string | null> {
    await this.ensureStorageReady();
    if (this.nativeCredentialResolver) {
      return (await this.nativeCredentialResolver.resolveCredential(providerId)).apiKey;
    }
    return this.credentialVault.getApiKey(providerId);
  }

  async getConnectionConfig(
    providerId: ProviderId,
  ): Promise<ProviderConnectionConfig | undefined> {
    await this.ensureStorageReady();
    if (this.nativeCredentialResolver) {
      return (await this.nativeCredentialResolver.resolveCredential(providerId)).connectionConfig;
    }
    return this.credentialVault.getConnectionConfig(providerId);
  }

  getNativeProviderSelection(): Readonly<{ providerId: ProviderId; modelId: string }> | null {
    const resolver = this.nativeCredentialResolver;
    return resolver ? Object.freeze({ providerId: resolver.providerId, modelId: resolver.modelId }) : null;
  }

  assertNativeProviderSelection(providerId: string, modelId: string): void {
    this.nativeCredentialResolver?.assertSelection(providerId, modelId);
  }

  async resolveManagedAxisMaterial(providerId: ProviderId): Promise<NativeAxisCredentialMaterial | null> {
    await this.ensureStorageReady();
    return this.nativeCredentialResolver?.resolveManagedAxisMaterial(providerId) ?? null;
  }

  async isConnected(providerId: ProviderId): Promise<boolean> {
    await this.ensureStorageReady();
    return this.credentialVault.isConnected(providerId);
  }

  async getAxisQuotaStatus(): Promise<{
    used: number;
    limit: number;
    resetsAt: string;
  }> {
    await this.ensureStorageReady();
    const dayKey = new Date().toISOString().slice(0, 10);
    const used = await this.options.quotaStore.getAxisQuotaUsage(dayKey);
    return {
      used,
      limit: AXIS_DAILY_LIMIT,
      resetsAt: getNextUtcDayBoundary(),
    };
  }

  async consumeAxisQuota(
    correlationId?: string,
  ): Promise<{ used: number; limit: number; resetsAt: string }> {
    await this.ensureStorageReady();
    const dayKey = new Date().toISOString().slice(0, 10);
    const used = await this.options.quotaStore.incrementAndGetQuota(dayKey);
    return {
      used,
      limit: AXIS_DAILY_LIMIT,
      resetsAt: getNextUtcDayBoundary(),
    };
  }

  private getCatalogService(): ProviderCatalogService {
    if (!this.catalogService) {
      this.catalogService = new ProviderCatalogService(
        this.registryService,
        this.getModelDiscoveryService(),
        async (provider: ProviderRegistryEntry) =>
          this.canExposeCatalogProvider(provider),
        {
          getModels: (providerId) => providerId === AXIS_PROVIDER_ID
            ? getAxisDiscoveredModels()
            : undefined,
        },
      );
    }
    return this.catalogService;
  }

  private getModelDiscoveryService() {
    if (!this.modelDiscoveryService) {
      this.modelDiscoveryService = new ProviderModelDiscoveryService(
        this.options.modelCacheStore,
        {
          resolveCredential: (providerId) =>
            this.credentialVault.resolveCredential(ProviderIdSchema.parse(providerId)),
        },
        this.registryService,
        undefined,
        undefined,
        undefined,
        new HttpModelDevCatalogSource(),
      );
    }
    return this.modelDiscoveryService;
  }

  static resetForTests(): void {
    ProviderCredentialService.resetForTests();
  }

  private async canExposeCatalogProvider(
    provider: ProviderRegistryEntry,
  ): Promise<boolean> {
    if (!provider.authModes.includes("platform_managed")) {
      return true;
    }
    return this.credentialService.isConnected(
      provider.providerId as ProviderId,
    );
  }

  private async ensureStorageReady(): Promise<void> {
    if (!this.options.ensureReady) {
      return;
    }

    if (!this.storageReadyPromise) {
      this.storageReadyPromise = this.options.ensureReady().catch((error) => {
        this.storageReadyPromise = null;
        throw error;
      });
    }

    await this.storageReadyPromise;
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "Unknown error";
}

function toErrorCode(error: unknown): string | undefined {
  return isDomainError(error) ? error.code : undefined;
}

function getNextUtcDayBoundary(): string {
  const now = new Date();
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
  return next.toISOString();
}
