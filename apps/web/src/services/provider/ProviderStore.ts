import {
  readSessionScopedSelection,
  writeSessionScopedSelection,
} from "./ProviderSelectionPreferences.js";
import {
  PROVIDER_MODEL_CACHE_MAX_AGE_MS,
  assertProviderModelDiscoveryAvailable,
  loadCompletePickerInventory,
  loadManageProviderModelInventory,
  includeManagedPickerModels,
  shouldLoadCompletePickerInventory,
  deriveSelectionSnapshot,
  sameHostedProviderSettings,
  resolveModelForResolvedProvider,
  resolveSelectedModelIdForProvider,
  type ProviderSelectionSnapshot,
} from "@legioncode/sdk";
/**
 * Provider Store - Centralized State Management
 *
 * Single source of truth for provider credentials, preferences, and resolution.
 * Provides typed interface for all provider operations with built-in error handling and caching.
 *
 * Usage:
 *   const store = ProviderStore.getInstance();
 *   await store.bootstrap();
 *   const { credentials, preferences } = store.getState();
 */

import {
  BYOKResolution as ProviderResolution,
  BYOKCredential as ProviderCredential,
  BYOKPreference as ProviderPreference,
  type BYOKCredentialConnectRequest,
  type BYOKCredentialValidateRequest,
  type BYOKCredentialValidateResponse,
  type BYOKDiscoveredProviderModelsRefreshResponse,
  type BYOKPreferencesUpdateRequest,
  type BYOKResolveRequest,
  ProviderRegistryEntry,
  canShowProviderInPrimaryUi,
} from "@repo/shared-types";
import {
  ProviderApiClient,
  type ProviderModelDiscoveryView,
  type ProviderModelOption,
  type ProviderModelsMetadata,
  type ProviderModelsPageResult,
  type ProviderModelsQuery,
} from "../api/providerClient.js";
import { resolveWebProviderProductPolicy } from "../../lib/provider-product-policy";
import { getHostedAccountId } from "../api/appServerClient.js";
import { preloadConnectedProviderModels } from "./ConnectedProviderModelPreloader.js";

const WEB_PROVIDER_POLICY = resolveWebProviderProductPolicy();
const HIDDEN_SELECTION = "Your selected model is hidden. Choose a visible model before sending.";

// Keep failed keys available for removal in Settings, but never use one as a routing default.
export function isConnectedCredential(credential: ProviderCredential): boolean {
  return credential.status === "connected" && credential.deletedAt === null;
}

function deriveConnectedSelection(input: Parameters<typeof deriveSelectionSnapshot>[0]) {
  return deriveSelectionSnapshot({ ...input, credentials: input.credentials.filter(isConnectedCredential) });
}

export type ProviderModelsMetadataState = ProviderModelsMetadata;

export interface ProviderModelsPageState {
  view: ProviderModelDiscoveryView;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ProviderAxisQuotaState {
  used: number;
  limit: number;
  resetsAt: string;
}

/**
 * Store state shape
 */
export interface ProviderStoreState {
  // Data
  catalog: ProviderRegistryEntry[];
  credentials: ProviderCredential[];
  preferences: ProviderPreference | null;
  providerModels: Record<string, ProviderModelOption[]>;
  manageProviderModels: Record<string, ProviderModelOption[]>;
  providerModelsMetadata: Record<string, ProviderModelsMetadataState>;
  providerModelsPage: Record<string, ProviderModelsPageState>;
  visibleModelIds: Record<string, Set<string>>;

  // Current selection
  selectedProviderId: string | null;
  selectedCredentialId: string | null;
  selectedModelId: string | null;

  // Computed
  lastResolvedConfig: ProviderResolution | null;
  axisQuota?: ProviderAxisQuotaState | null;

  // Status tracking
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  visibilitySaveError?: string;
  isValidating: boolean;
  loadingModelsForProviderId: string | null;
  loadingManageModelsForProviderIds: Record<string, boolean>;
  selectedModelView: ProviderModelDiscoveryView;
  refreshingModelsForProviderId: string | null;
}

type ProviderWorkspaceGlobalState = Pick<
  ProviderStoreState,
  | "catalog"
  | "credentials"
  | "preferences"
  | "providerModels"
  | "manageProviderModels"
  | "providerModelsMetadata"
  | "providerModelsPage"
  | "visibleModelIds"
>;

type ProviderRunScopedState = Pick<
  ProviderStoreState,
  | "selectedProviderId"
  | "selectedCredentialId"
  | "selectedModelId"
  | "lastResolvedConfig"
  | "axisQuota"
>;

type ProviderOperationalState = Pick<
  ProviderStoreState,
  | "status"
  | "error"
  | "isValidating"
  | "loadingModelsForProviderId"
  | "loadingManageModelsForProviderIds"
  | "selectedModelView"
  | "refreshingModelsForProviderId"
>;

type InflightScope = "workspace" | "run";

interface InflightRequest {
  promise: Promise<unknown>;
  scope: InflightScope;
}

export type ConnectCredentialRequest = BYOKCredentialConnectRequest;
export type ValidateCredentialRequest = BYOKCredentialValidateRequest;

/**
 * API client contract for store operations.
 * Keeps store testable and decoupled from concrete client implementation.
 */
export interface ProviderApiClientContract {
  getCatalog(): Promise<ProviderRegistryEntry[]>;
  getProviderModels(
    providerId: string,
    query?: ProviderModelsQuery,
  ): Promise<ProviderModelsPageResult>;
  refreshProviderModels(
    providerId: string,
  ): Promise<BYOKDiscoveredProviderModelsRefreshResponse>;
  getCredentials(): Promise<ProviderCredential[]>;
  getPreferences(): Promise<ProviderPreference>;
  connectCredential(req: ConnectCredentialRequest): Promise<ProviderCredential>;
  disconnectCredential(credentialId: string): Promise<void>;
  validateCredential(
    credentialId: string,
    req: ValidateCredentialRequest,
  ): Promise<BYOKCredentialValidateResponse>;
  updatePreferences(
    req: BYOKPreferencesUpdateRequest,
  ): Promise<ProviderPreference>;
  resolveForChat(req: BYOKResolveRequest): Promise<ProviderResolution>;
}

export interface SessionSelectionRequest {
  providerId: string;
  credentialId: string;
  modelId?: string;
  rememberForNewChats?: boolean;
}

export interface LoadProviderModelsOptions {
  view?: ProviderModelDiscoveryView;
  cursor?: string;
  surface?: "picker" | "manage";
  limit?: number;
  append?: boolean;
}

interface ResolvedLoadProviderModelsOptions {
  view: ProviderModelDiscoveryView;
  cursor?: string;
  surface: "picker" | "manage";
  limit: number;
  append: boolean;
}

/**
 * Store initialization options
 */
export interface ProviderStoreOptions {
  apiClient?: ProviderApiClientContract;
  enableLogging?: boolean;
}

/**
 * ProviderStore - Manages all provider state and operations
 */
export class ProviderStore {
  private static instance: ProviderStore;
  private state: ProviderStoreState;
  private activeRunId: string | null = null;
  private activeWorkspaceId: string | null = null;
  private activeSessionId: string | null = null;
  private hasExplicitSessionSelection = false;
  private apiClient: ProviderApiClientContract;
  private listeners: Set<(state: ProviderStoreState) => void> = new Set();
  private inflight: Map<string, InflightRequest> = new Map();
  private bootstrapPromise: Promise<void> | null = null;
  private lastResolveSelectionKey: string | null = null;
  private workspaceEpoch = 0;
  private runScopeEpoch = 0;
  private enableLogging: boolean;

  private constructor(
    apiClient: ProviderApiClientContract,
    enableLogging = false,
  ) {
    this.apiClient = apiClient;
    this.enableLogging = enableLogging;
    this.state = createInitialStoreState();
  }

  /**
   * Get or create singleton instance
   */
  static getInstance(options?: ProviderStoreOptions): ProviderStore {
    if (!ProviderStore.instance) {
      let store: ProviderStore | null = null;
      const apiClient =
        options?.apiClient ??
        new ProviderApiClient({
          getRunId: () => store?.activeRunId ?? null,
          getWorkspaceId: () => store?.activeWorkspaceId ?? null,
        });
      store = new ProviderStore(apiClient, options?.enableLogging ?? false);
      ProviderStore.instance = store;
    }
    return ProviderStore.instance;
  }

  getActiveWorkspaceId(): string | null {
    return this.activeWorkspaceId;
  }

  setActiveWorkspaceId(workspaceId: string | null): boolean {
    if (this.activeWorkspaceId === workspaceId) {
      return workspaceId !== null && this.state.status === "idle";
    }

    this.activeWorkspaceId = workspaceId;
    this.workspaceEpoch += 1;
    this.runScopeEpoch += 1;
    this.inflight.clear();
    this.bootstrapPromise = null;
    this.lastResolveSelectionKey = null;
    this.activeRunId = null;
    this.activeSessionId = null;
    this.hasExplicitSessionSelection = false;
    // A first visit without a project is idle. Only a failed request is an error.
    this.state = createInitialStoreState();
    this.emit();
    return workspaceId !== null;
  }

  /**
   * Bind store state to active run scope.
   * Resets run-scoped state when run changes to prevent cross-run leakage.
   * Returns true if bootstrap should be called.
   */
  setActiveRunId(runId: string): boolean {
    if (!runId) {
      return false;
    }

    if (this.activeRunId === runId) {
      return this.state.status === "idle";
    }

    const previousRunId = this.activeRunId;
    const didSwitchRun = previousRunId !== null && previousRunId !== runId;
    this.activeRunId = runId;

    if (didSwitchRun) {
      this.log("[run] switched active run, resetting run-scoped state", {
        previousRunId,
        nextRunId: runId,
      });
      this.resetRunScope(true);
    }
    if (hasWorkspaceGlobalState(this.state)) {
      return false;
    }

    return true;
  }

  clearActiveRunId(): boolean {
    if (this.activeRunId === null) {
      return false;
    }

    const previousRunId = this.activeRunId;
    this.activeRunId = null;
    this.log("[run] cleared active run scope", { previousRunId });
    this.resetRunScope(true);
    return true;
  }

  setActiveSessionId(sessionId: string): void {
    if (!sessionId || this.activeSessionId === sessionId) return;
    const previousSessionId = this.activeSessionId;
    this.activeSessionId = sessionId;
    this.runScopeEpoch += 1;
    this.clearInflightByScope("run");
    this.lastResolveSelectionKey = null;
    const defaults = deriveConnectedSelection({
      catalog: this.state.catalog,
      credentials: this.state.credentials,
      preferences: this.state.preferences,
      providerModels: this.state.providerModels,
      visibleModelIds: this.state.visibleModelIds,
      selectedProviderId: null,
      selectedCredentialId: null,
      selectedModelId: null,
      hasExplicitSessionSelection: this.hasExplicitSessionSelection,
    });
    const saved = readSessionScopedSelection(sessionId);
    this.hasExplicitSessionSelection = saved !== null;
    this.state = {
      ...this.state,
      ...createInitialRunScopedState(),
      ...(saved ?? defaults),
      status: this.state.status,
      error: null,
    };
    this.log("[session] switched provider selection scope", {
      previousSessionId,
      nextSessionId: sessionId,
    });
    this.emit();
  }

  /**
   * Get current state with deep-copied visibleModelIds to prevent mutations
   */
  getState(): ProviderStoreState {
    return {
      ...this.state,
      visibleModelIds: this.copyVisibleModelIds(this.state.visibleModelIds),
    };
  }

  /** Carry an unsent composer's explicit choice into the chat it creates. */
  copySessionSelection(sourceSessionId: string, destinationSessionId: string): void {
    const source = this.getStateForSession(sourceSessionId);
    // A new setup chat can be created before the first key or model loads.
    // Do not pin a blank inventory as the user's explicit routing choice.
    if (!source.selectedProviderId || !source.selectedCredentialId || !source.selectedModelId) return;
    writeSessionScopedSelection(destinationSessionId, {
      selectedProviderId: source.selectedProviderId,
      selectedCredentialId: source.selectedCredentialId,
      selectedModelId: source.selectedModelId,
    });
  }

  getStateForSession(sessionId: string): ProviderStoreState {
    if (this.activeSessionId === sessionId) {
      return this.getState();
    }
    const saved = readSessionScopedSelection(sessionId);
    const defaults = deriveConnectedSelection({
      catalog: this.state.catalog,
      credentials: this.state.credentials,
      preferences: this.state.preferences,
      providerModels: this.state.providerModels,
      visibleModelIds: this.state.visibleModelIds,
      selectedProviderId: null,
      selectedCredentialId: null,
      selectedModelId: null,
      hasExplicitSessionSelection: this.hasExplicitSessionSelection,
    });
    return {
      ...this.getState(),
      ...(saved ?? defaults),
      lastResolvedConfig: null,
      axisQuota: null,
      error: null,
    };
  }

  /**
   * Deep copy visibleModelIds to prevent external mutations
   */
  private copyVisibleModelIds(
    visibleModelIds: Record<string, Set<string>>,
  ): Record<string, Set<string>> {
    const copy: Record<string, Set<string>> = {};
    for (const [providerId, modelSet] of Object.entries(visibleModelIds)) {
      copy[providerId] = new Set(modelSet);
    }
    return copy;
  }

  /**
   * Subscribe to state changes
   */
  subscribe(listener: (state: ProviderStoreState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Bootstrap store: fetch catalog, credentials, preferences
   */
  async bootstrap(refreshAccountId?: string): Promise<void> {
    this.log("[bootstrap] Starting");

    if (this.bootstrapPromise) {
      this.log("[bootstrap] Request already in flight");
      await this.bootstrapPromise;
      return;
    }

    const epoch = this.workspaceEpoch;
    const promise = this.executeBootstrap(epoch, refreshAccountId);
    this.bootstrapPromise = promise;
    try {
      await promise;
    } finally {
      if (this.bootstrapPromise === promise) {
        this.bootstrapPromise = null;
      }
    }
  }

  private async executeBootstrap(epoch: number, refreshAccountId?: string): Promise<void> {
    if (refreshAccountId) {
      // A foreground read must not abort the credential or preference reads
      // belonging to an existing write on the shared provider transport.
      await Promise.allSettled([...this.inflight.values()].map(({ promise }) => promise));
      if (epoch !== this.workspaceEpoch || this.inflight.size) return;
    } else {
      this.setState({ status: "loading", error: null });
    }
    const prior = this.state;
    const superseded = () => refreshAccountId && (this.inflight.size > 0 ||
      prior.credentials !== this.state.credentials || prior.preferences !== this.state.preferences ||
      prior.visibleModelIds !== this.state.visibleModelIds);
    try {
      const [rawCatalog, savedKeys, preferences] = await Promise.all([
        this.apiClient.getCatalog(),
        this.apiClient.getCredentials(),
        this.apiClient.getPreferences(),
      ]);
      const credentials = savedKeys.filter((key) => key.deletedAt === null);
      const catalog = rawCatalog.filter((entry) =>
        canShowProviderInPrimaryUi(WEB_PROVIDER_POLICY, entry.providerId),
      );
      if (this.isWorkspaceEpochStale("bootstrap", epoch) || superseded()) {
        return;
      }
      this.verifyOwner([preferences, ...savedKeys]);
      if (refreshAccountId && prior.status === "ready" && sameHostedProviderSettings(prior, { credentials, preferences })) return;
      const inventory = refreshAccountId ? createInitialWorkspaceGlobalState() : this.state;
      const visibleModelIds = this.hydrateVisibleModelIds(preferences);
      const selection = deriveConnectedSelection({
        catalog,
        credentials,
        preferences,
        providerModels: inventory.providerModels,
        visibleModelIds,
        selectedProviderId: this.hasExplicitSessionSelection ? this.state.selectedProviderId : null,
        selectedCredentialId: this.hasExplicitSessionSelection ? this.state.selectedCredentialId : null,
        selectedModelId: this.hasExplicitSessionSelection ? this.state.selectedModelId : null,
        hasExplicitSessionSelection: this.hasExplicitSessionSelection,
      });

      this.setState({
        ...(refreshAccountId ? inventory : {}),
        catalog,
        credentials,
        preferences,
        visibleModelIds,
        selectedProviderId: selection.selectedProviderId,
        selectedCredentialId: selection.selectedCredentialId,
        selectedModelId: selection.selectedModelId,
        status: "ready",
        error: selection.selectedProviderId && selection.selectedModelId &&
          visibleModelIds[selection.selectedProviderId]?.has(selection.selectedModelId) === false
          ? HIDDEN_SELECTION : null,
      });

      this.log("[bootstrap] Success", {
        providers: catalog.length,
        credentials: credentials.length,
      });

      void preloadConnectedProviderModels({
        catalog,
        credentials,
        selectedProviderId: selection.selectedProviderId,
        selectedModelId: selection.selectedModelId,
        visibleModelIds,
        loadPickerModels: (providerId) =>
          this.ensureProviderModelsFresh(providerId),
        loadManageModels: (providerId) =>
          this.loadManageProviderModels(providerId),
        isCurrent: () => epoch === this.workspaceEpoch,
      });
    } catch (error) {
      if (this.isWorkspaceEpochStale("bootstrap", epoch) || superseded()) {
        return;
      }
      const message =
        error instanceof Error
          ? error.message
          : "Failed to bootstrap provider state";
      this.setState({
        status: "error",
        error: message,
      });
      this.log("[bootstrap] Error", { error: message });
      throw error;
    }
  }

  /**
   * Hydrate visibility state from persisted preferences
   * - If provider is in preferences with models: show only those models
   * - If provider is in preferences with empty array: show no models
   * - If provider is not in preferences: show all models (default)
   */
  private hydrateVisibleModelIds(
    preferences: ProviderPreference | null,
  ): Record<string, Set<string>> {
    const result: Record<string, Set<string>> = {};

    if (!preferences?.visibleModelIds) {
      return result;
    }

    // Convert arrays from preference to Sets
    for (const [providerId, modelIds] of Object.entries(
      preferences.visibleModelIds,
    )) {
      // Empty array = no models visible, non-empty = only those models visible
      result[providerId] = new Set(modelIds);
    }

    return result;
  }

  private verifyOwner(values: ReadonlyArray<{ userId: string; workspaceId: string }>): void {
    const accountId = getHostedAccountId();
    if (values.some(item => item.userId !== accountId || item.workspaceId !== this.activeWorkspaceId))
      throw new Error("Provider settings belong to another account or workspace.");
  }

  async connectCredential(req: ConnectCredentialRequest): Promise<void> {
    // A second submit may contain a different key. Never acknowledge it with
    // the first write's result or abort an already submitted save.
    const key = "connect";
    if (this.inflight.has(key)) throw new Error("A provider key is already being saved.");
    const promise = this.executeConnect(req);
    this.trackInflight(key, promise, "workspace");
    try {
      await promise;
    } finally {
      if (this.inflight.get(key)?.promise === promise) this.inflight.delete(key);
    }
  }

  private async executeConnect(req: ConnectCredentialRequest): Promise<void> {
    const epoch = this.workspaceEpoch;
    const requireCurrent = () => {
      if (epoch !== this.workspaceEpoch)
        throw new DOMException("The provider workspace changed. Check Cloud settings.", "AbortError");
    };
    const credential = await this.apiClient.connectCredential(req);
    requireCurrent();
    this.verifyOwner([credential]);
    if (credential.providerId !== req.providerId || !isConnectedCredential(credential))
      throw new Error("The provider did not confirm this connection.");

    // Use the same read as a fresh Desktop Cloud session. A reconnect may
    // change the active key, preferences and the available model inventory.
    const [savedKeys, preferences] = await Promise.all([
      this.apiClient.getCredentials(),
      this.apiClient.getPreferences(),
    ]);
    requireCurrent();
    this.verifyOwner([preferences, ...savedKeys]);
    const credentials = savedKeys.filter(key => key.deletedAt === null);
    if (!credentials.some(key => key.providerId === credential.providerId &&
        key.credentialId === credential.credentialId && isConnectedCredential(key)))
      throw new Error("Couldn’t confirm the saved Cloud key. Reload provider settings before retrying.");
    const visibleModelIds = this.hydrateVisibleModelIds(preferences);
    const providerModels = { ...this.state.providerModels };
    const manageProviderModels = { ...this.state.manageProviderModels };
    const providerModelsMetadata = { ...this.state.providerModelsMetadata };
    const providerModelsPage = { ...this.state.providerModelsPage };
    for (const inventory of [providerModels, manageProviderModels, providerModelsMetadata, providerModelsPage])
      delete inventory[req.providerId];
    const selection = deriveConnectedSelection({
      catalog: this.state.catalog, credentials, preferences,
      providerModels, visibleModelIds,
      selectedProviderId: this.hasExplicitSessionSelection ? this.state.selectedProviderId : null,
      selectedCredentialId: this.hasExplicitSessionSelection ? this.state.selectedCredentialId : null,
      selectedModelId: this.hasExplicitSessionSelection ? this.state.selectedModelId : null,
      hasExplicitSessionSelection: this.hasExplicitSessionSelection,
    });
    this.setState({ credentials, preferences, visibleModelIds, ...selection,
      providerModels, manageProviderModels, providerModelsMetadata, providerModelsPage, error: null });
    try {
      await this.loadProviderModels(req.providerId);
    } catch {
      requireCurrent();
      this.setState({ error: "Cloud key saved. Refresh models to retry discovery." });
    }
    requireCurrent();
  }

  /**
   * Disconnect a credential
   */
  async disconnectCredential(credentialId: string): Promise<void> {
    const key = `disconnect:${credentialId}`;

    if (this.inflight.has(key)) {
      this.log("[disconnectCredential] Request already in flight");
      await this.inflight.get(key)?.promise;
      return;
    }

    const promise = this.executeDisconnect(credentialId);
    this.trackInflight(key, promise, "workspace");

    try {
      await promise;
    } finally {
      this.inflight.delete(key);
    }
  }

  /**
   * Internal disconnect implementation
   */
  private async executeDisconnect(credentialId: string): Promise<void> {
    this.log("[disconnectCredential] Starting", { credentialId });
    const epoch = this.workspaceEpoch;

    try {
      await this.apiClient.disconnectCredential(credentialId);
      if (this.isWorkspaceEpochStale("disconnectCredential", epoch)) {
        return;
      }

      // Remove from credentials list
      const nextCredentials = this.state.credentials.filter(
        (credential) => credential.credentialId !== credentialId,
      );
      const selection = deriveConnectedSelection({
        catalog: this.state.catalog,
        credentials: nextCredentials,
        preferences: this.state.preferences,
        providerModels: this.state.providerModels,
        visibleModelIds: this.state.visibleModelIds,
        selectedProviderId: this.state.selectedProviderId,
        // An explicit route must remain unavailable until the user chooses a new key.
        selectedCredentialId: this.state.selectedCredentialId,
        selectedModelId: this.state.selectedModelId,
        hasExplicitSessionSelection: this.hasExplicitSessionSelection,
      });
      this.setState({
        credentials: nextCredentials,
        selectedProviderId: selection.selectedProviderId,
        selectedCredentialId: selection.selectedCredentialId,
        selectedModelId: selection.selectedModelId,
      });

      this.log("[disconnectCredential] Success", { credentialId });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to disconnect credential";
      this.log("[disconnectCredential] Error", { error: message });
      throw error;
    }
  }

  /**
   * Validate a credential (format or live)
   */
  async validateCredential(
    credentialId: string,
    mode: "format" | "live",
  ): Promise<void> {
    const key = `validate:${credentialId}:${mode}`;

    if (this.inflight.has(key)) {
      this.log("[validateCredential] Request already in flight");
      await this.inflight.get(key)?.promise;
      return;
    }

    this.setState({ isValidating: true });

    const promise = this.executeValidate(credentialId, mode);
    this.trackInflight(key, promise, "workspace");

    try {
      await promise;
    } finally {
      this.inflight.delete(key);
      this.setState({ isValidating: false });
    }
  }

  /**
   * Internal validate implementation
   */
  private async executeValidate(
    credentialId: string,
    mode: "format" | "live",
  ): Promise<void> {
    this.log("[validateCredential] Starting", { credentialId, mode });
    const epoch = this.workspaceEpoch;

    try {
      const result = await this.apiClient.validateCredential(credentialId, { mode });
      if (this.isWorkspaceEpochStale("validateCredential", epoch)) {
        return;
      }

      if (result.credentialId !== credentialId || !result.valid) {
        throw new Error(mode === "format" ? "The saved key format is invalid." : "Provider validation failed.");
      }
      // A format check cannot establish that the provider accepts the key.
      if (mode === "live") {
        this.setState({
          credentials: this.state.credentials.map((credential) =>
            credential.credentialId === credentialId && credential.status === "failed" && credential.deletedAt === null
              ? { ...credential, status: "connected" as const }
              : credential,
          ),
        });
      }

      this.log("[validateCredential] Success", { credentialId, mode });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Validation failed";
      this.log("[validateCredential] Error", { error: message });
      throw error;
    }
  }

  /**
   * Update workspace preferences
   */
  async updatePreferences(
    partial: BYOKPreferencesUpdateRequest,
  ): Promise<void> {
    const key = "preferences";

    // A second edit has a different payload even while the first is pending.
    // Keep write order and never replay queued edits into a new workspace.
    const previous = this.inflight.get(key)?.promise;
    const epoch = this.workspaceEpoch;
    const promise = previous
      ? previous.catch(() => undefined).then(() => {
          if (epoch === this.workspaceEpoch) return this.executeUpdatePreferences(partial);
        })
      : this.executeUpdatePreferences(partial);
    this.trackInflight(key, promise, "workspace");
    try {
      await promise;
    } finally {
      if (this.inflight.get(key)?.promise === promise) this.inflight.delete(key);
    }
  }

  async loadProviderModels(
    providerId: string,
    options: LoadProviderModelsOptions = {},
  ): Promise<ProviderModelOption[]> {
    const resolvedOptions = this.resolveLoadOptions(providerId, options);
    const key = [
      "models",
      providerId,
      resolvedOptions.view,
      resolvedOptions.cursor ?? "start",
      resolvedOptions.append ? "append" : "replace",
      resolvedOptions.limit,
    ].join(":");

    if (this.inflight.has(key)) {
      this.log("[loadProviderModels] Request already in flight", {
        providerId,
        ...resolvedOptions,
      });
      return (await this.inflight.get(key)?.promise) as ProviderModelOption[];
    }

    this.setState({ loadingModelsForProviderId: providerId });
    const promise = this.executeLoadProviderModels(
      providerId,
      resolvedOptions,
      this.workspaceEpoch,
    );
    this.trackInflight(key, promise, "workspace");

    try {
      return (await promise) as ProviderModelOption[];
    } finally {
      this.inflight.delete(key);
      if (this.state.loadingModelsForProviderId === providerId) {
        this.setState({ loadingModelsForProviderId: null });
      }
    }
  }

  async loadManageProviderModels(
    providerId: string,
    limit = 150,
  ): Promise<ProviderModelOption[]> {
    const key = ["manage-models", providerId, limit].join(":");
    if (this.inflight.has(key)) {
      return (await this.inflight.get(key)?.promise) as ProviderModelOption[];
    }

    this.setState({
      loadingManageModelsForProviderIds: {
        ...this.state.loadingManageModelsForProviderIds,
        [providerId]: true,
      },
    });
    const promise = this.executeLoadManageProviderModels(
      providerId,
      limit,
      this.workspaceEpoch,
    );
    this.trackInflight(key, promise, "workspace");

    try {
      return (await promise) as ProviderModelOption[];
    } finally {
      this.inflight.delete(key);
      this.setState({
        loadingManageModelsForProviderIds: {
          ...this.state.loadingManageModelsForProviderIds,
          [providerId]: false,
        },
      });
    }
  }

  async loadMoreProviderModels(
    providerId: string,
  ): Promise<ProviderModelOption[]> {
    const pageState = this.state.providerModelsPage[providerId];
    if (!pageState?.hasMore || !pageState.nextCursor) {
      return this.state.providerModels[providerId] ?? [];
    }
    return this.loadProviderModels(providerId, {
      view: pageState.view,
      cursor: pageState.nextCursor,
      append: true,
    });
  }

  async ensureProviderModelsFresh(
    providerId: string,
  ): Promise<ProviderModelOption[]> {
    const cachedModels = this.state.providerModels[providerId];
    if (!cachedModels) {
      return this.loadProviderModels(providerId);
    }

    const metadata = this.state.providerModelsMetadata[providerId];
    const fetchedAt = Date.parse(metadata?.fetchedAt ?? "");
    const isExpired =
      !Number.isFinite(fetchedAt) ||
      Date.now() - fetchedAt >= PROVIDER_MODEL_CACHE_MAX_AGE_MS;
    if (!metadata?.stale && !isExpired) {
      return cachedModels;
    }

    await this.refreshProviderModels(providerId);
    return this.state.providerModels[providerId] ?? cachedModels;
  }

  async refreshProviderModels(providerId: string): Promise<void> {
    const key = `refresh-models:${providerId}`;
    if (this.inflight.has(key)) {
      await this.inflight.get(key)?.promise;
      return;
    }

    this.setState({ refreshingModelsForProviderId: providerId });
    const promise = this.executeRefreshProviderModels(
      providerId,
      this.workspaceEpoch,
    );
    this.trackInflight(key, promise, "workspace");
    try {
      await promise;
    } finally {
      this.inflight.delete(key);
      if (this.state.refreshingModelsForProviderId === providerId) {
        this.setState({ refreshingModelsForProviderId: null });
      }
    }
  }

  async setModelView(view: ProviderModelDiscoveryView): Promise<void> {
    if (this.state.selectedModelView === view) {
      return;
    }
    this.setState({ selectedModelView: view });
    if (!this.state.selectedProviderId) {
      return;
    }
    await this.loadProviderModels(this.state.selectedProviderId, {
      view,
      append: false,
    });
  }

  private async executeLoadProviderModels(
    providerId: string,
    options: ResolvedLoadProviderModelsOptions,
    epoch: number,
  ): Promise<ProviderModelOption[]> {
    this.log("[loadProviderModels] Starting", { providerId, ...options });
    try {
      const query = {
        view: options.view,
        surface: options.surface,
        limit: options.limit,
        cursor: options.cursor,
      };
      const result = shouldLoadCompletePickerInventory({
        providerId,
        ...options,
      })
        ? await loadCompletePickerInventory({
            providerId,
            loadPage: (pageQuery) =>
              this.apiClient.getProviderModels(providerId, pageQuery),
          })
        : await this.apiClient.getProviderModels(providerId, query);
      if (this.isWorkspaceEpochStale("loadProviderModels", epoch)) {
        return result.models;
      }

      assertProviderModelDiscoveryAvailable(result);
      const currentModels = this.state.providerModels[providerId] ?? [];
      const mergedModels = options.append
        ? mergeModelsById(currentModels, result.models)
        : result.models;
      const pickerModels = this.syncPickerModelsWithVisibleManagedModels(
        providerId,
        mergedModels,
        this.state.visibleModelIds,
      );

      this.setState({
        providerModels: {
          ...this.state.providerModels,
          [providerId]: pickerModels,
        },
        providerModelsPage: {
          ...this.state.providerModelsPage,
          [providerId]: {
            view: result.view,
            hasMore: result.page.hasMore,
            nextCursor: result.page.nextCursor ?? null,
          },
        },
        providerModelsMetadata: {
          ...this.state.providerModelsMetadata,
          [providerId]: result.metadata,
        },
        selectedModelView: result.view,
        selectedModelId:
          this.state.selectedProviderId === providerId && !this.hasExplicitSessionSelection
            ? resolveSelectedModelIdForProvider(
                providerId,
                this.state.selectedModelId,
                pickerModels,
                this.state.visibleModelIds,
              )
            : this.state.selectedModelId,
      });
      this.log("[loadProviderModels] Success", {
        providerId,
        modelCount: pickerModels.length,
        view: result.view,
        hasMore: result.page.hasMore,
        stale: result.metadata.stale,
      });
      return pickerModels;
    } catch (error) {
      if (this.isWorkspaceEpochStale("loadProviderModels", epoch)) {
        return this.state.providerModels[providerId] ?? [];
      }

      const message =
        error instanceof Error
          ? error.message
          : "Failed to load provider models";
      // A failed continuation must leave the last successful cursor available for Retry.
      if (options.append && this.state.providerModelsPage[providerId]) {
        this.setState({ error: message });
        throw error;
      }
      this.setState({
        providerModels: {
          ...this.state.providerModels,
          [providerId]: this.state.providerModels[providerId] ?? [],
        },
        providerModelsPage: {
          ...this.state.providerModelsPage,
          [providerId]: {
            view: options.view,
            hasMore: false,
            nextCursor: null,
          },
        },
        providerModelsMetadata: {
          ...this.state.providerModelsMetadata,
          [providerId]: {
            fetchedAt: new Date().toISOString(),
            stale: false,
            source: "cache",
            status: "unavailable",
            statusReason: "cache_unavailable",
          },
        },
        error: message,
      });

      this.log("[loadProviderModels] Error", {
        providerId,
        error: message,
      });
      throw error;
    }
  }

  private async executeLoadManageProviderModels(
    providerId: string,
    limit: number,
    epoch: number,
  ): Promise<ProviderModelOption[]> {
    this.log("[loadManageProviderModels] Starting", { providerId, limit });
    try {
      const result = await loadManageProviderModelInventory({
        providerId,
        limit,
        loadPage: (query) => this.apiClient.getProviderModels(providerId, query),
      });
      const models = result.models;
      if (this.isWorkspaceEpochStale("loadManageProviderModels", epoch)) {
        return models;
      }

      this.setState({
        manageProviderModels: {
          ...this.state.manageProviderModels,
          [providerId]: models,
        },
        providerModels: {
          ...this.state.providerModels,
          [providerId]: this.syncPickerModelsWithVisibleManagedModels(
            providerId,
            this.state.providerModels[providerId] ?? [],
            this.state.visibleModelIds,
            models,
          ),
        },
      });

      this.log("[loadManageProviderModels] Success", {
        providerId,
        modelCount: models.length,
      });
      return models;
    } catch (error) {
      if (this.isWorkspaceEpochStale("loadManageProviderModels", epoch)) {
        return this.state.manageProviderModels[providerId] ?? [];
      }
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load management models";
      this.setState({
        manageProviderModels: {
          ...this.state.manageProviderModels,
          [providerId]: this.state.manageProviderModels[providerId] ?? [],
        },
        error: message,
      });
      this.log("[loadManageProviderModels] Error", {
        providerId,
        error: message,
      });
      throw error;
    }
  }

  private async executeRefreshProviderModels(
    providerId: string,
    epoch: number,
  ): Promise<void> {
    this.log("[refreshProviderModels] Starting", { providerId });
    await this.apiClient.refreshProviderModels(providerId);
    if (this.isWorkspaceEpochStale("refreshProviderModels", epoch)) {
      return;
    }
    await this.loadProviderModels(providerId);
    if (
      Object.prototype.hasOwnProperty.call(
        this.state.manageProviderModels,
        providerId,
      )
    ) {
      await this.loadManageProviderModels(
        providerId,
        this.state.manageProviderModels[providerId]?.length || 150,
      );
    }
  }

  /**
   * Internal preferences update implementation
   */
  private async executeUpdatePreferences(
    partial: BYOKPreferencesUpdateRequest,
  ): Promise<void> {
    this.log("[updatePreferences] Starting", partial);
    const epoch = this.workspaceEpoch;

    try {
      const updated = await this.apiClient.updatePreferences(partial);
      if (this.isWorkspaceEpochStale("updatePreferences", epoch)) {
        return;
      }
      this.verifyOwner([updated]);
      if (partial.defaultModelId && (updated.defaultModelId !== partial.defaultModelId ||
          (partial.defaultProviderId && updated.defaultProviderId !== partial.defaultProviderId))) {
        throw new Error("Cloud did not confirm the new chat model.");
      }
      const selection = deriveConnectedSelection({
        catalog: this.state.catalog,
        credentials: this.state.credentials,
        preferences: updated,
        providerModels: this.state.providerModels,
        visibleModelIds: this.state.visibleModelIds,
        selectedProviderId: this.state.selectedProviderId,
        selectedCredentialId: this.state.selectedCredentialId,
        selectedModelId: this.state.selectedModelId,
        hasExplicitSessionSelection: this.hasExplicitSessionSelection,
      });

      this.setState({
        preferences: updated,
        selectedProviderId: selection.selectedProviderId,
        selectedCredentialId: selection.selectedCredentialId,
        selectedModelId: selection.selectedModelId,
      });

      this.log("[updatePreferences] Success");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update preferences";
      this.log("[updatePreferences] Error", { error: message });
      throw error;
    }
  }

  /**
   * Set current provider/credential/model selection
   */
  setSelection(
    providerId: string,
    credentialId: string,
    modelId?: string,
  ): void {
    this.log("[setSelection] Updating", {
      providerId,
      credentialId,
      modelId,
    });

    this.setState({
      selectedProviderId: providerId,
      selectedCredentialId: credentialId,
      selectedModelId: modelId || null,
      error: null,
    });
    this.hasExplicitSessionSelection = true;
    this.persistSessionScopedSelection({
      selectedProviderId: providerId,
      selectedCredentialId: credentialId,
      selectedModelId: modelId || null,
    });
  }

  /**
   * Apply session selection through a single authoritative write path.
   * Updates selection and resolves runtime config in one operation.
   */
  async applySessionSelection(
    request: SessionSelectionRequest,
  ): Promise<ProviderResolution> {
    const epoch = this.workspaceEpoch;
    const selection = {
      selectedProviderId: request.providerId,
      selectedCredentialId: request.credentialId,
      selectedModelId: request.modelId ?? null,
    } satisfies ProviderSelectionSnapshot;
    this.setSelection(
      selection.selectedProviderId,
      selection.selectedCredentialId,
      selection.selectedModelId ?? undefined,
    );
    const resolved = await this.resolveForChat();
    // Only an explicit picker choice can change the workspace default. A
    // background resolve or an older chat opening must never write it back.
    if (request.rememberForNewChats && request.modelId && epoch === this.workspaceEpoch &&
        this.state.selectedProviderId === resolved.providerId &&
        this.state.selectedCredentialId === resolved.credentialId &&
        this.state.selectedModelId === resolved.modelId) {
      await this.updatePreferences({ defaultProviderId: resolved.providerId, defaultModelId: resolved.modelId });
    }
    return resolved;
  }

  /** Warm only the active picker. A speculative lookup must never cancel
   * a different selection's explicit resolve on the shared transport. */
  async prepareForChat(runId: string, sessionId: string): Promise<void> {
    if (this.activeRunId !== runId || this.activeSessionId !== sessionId ||
        this.getExplicitSelectionUnavailableReason()) return;
    for (const key of this.inflight.keys()) {
      if (key.startsWith("resolve:")) return;
    }
    await this.resolveForChat();
  }

  /**
   * Resolve provider configuration for chat
   *
   * Returns the effective provider config based on selection and preferences.
   */
  async resolveForChat(): Promise<ProviderResolution> {
    const unavailableReason = this.getExplicitSelectionUnavailableReason();
    if (unavailableReason) {
      this.setState({ error: unavailableReason });
      throw new Error(unavailableReason);
    }
    const selection = deriveConnectedSelection({
      catalog: this.state.catalog,
      credentials: this.state.credentials,
      preferences: this.state.preferences,
      providerModels: this.state.providerModels,
      visibleModelIds: this.state.visibleModelIds,
      selectedProviderId: this.state.selectedProviderId,
      selectedCredentialId: this.state.selectedCredentialId,
      selectedModelId: this.state.selectedModelId,
      hasExplicitSessionSelection: this.hasExplicitSessionSelection,
    });
    const selectionKey = this.buildResolveSelectionKey(selection);

    if (
      this.state.lastResolvedConfig &&
      this.lastResolveSelectionKey === selectionKey
    ) {
      return this.state.lastResolvedConfig;
    }

    // Dedupe only identical selections. A single global key lets a slow
    // resolution for model A satisfy a later selection of model B.
    const key = `resolve:${selectionKey}`;

    if (this.inflight.has(key)) {
      this.log("[resolveForChat] Request already in flight");
      return (await this.inflight.get(key)?.promise) as ProviderResolution;
    }

    const promise = this.executeResolve(
      selection,
      selectionKey,
      this.runScopeEpoch,
    );
    this.trackInflight(key, promise, "run");

    try {
      return (await promise) as ProviderResolution;
    } finally {
      if (this.inflight.get(key)?.promise === promise) {
        this.inflight.delete(key);
      }
    }
  }

  /**
   * Internal resolve implementation
   */
  private async executeResolve(
    selection: ProviderSelectionSnapshot,
    selectionKey: string,
    epoch: number,
  ): Promise<ProviderResolution> {
    this.log("[resolveForChat] Starting");
    // A different session may own the picker by the time the request resolves.
    const explicitSelection = this.hasExplicitSessionSelection;
    const { providerModels, visibleModelIds } = this.state;
    const request: {
      providerId?: string;
      credentialId?: string;
      modelId?: string;
    } = {};
    if (selection.selectedProviderId) {
      request.providerId = selection.selectedProviderId;
    }
    if (selection.selectedCredentialId) {
      request.credentialId = selection.selectedCredentialId;
    }
    if (selection.selectedModelId) {
      request.modelId = selection.selectedModelId;
    }

    try {
      const config = await this.apiClient.resolveForChat(request);
      const normalizedCredentialId =
        config.credentialId.trim().length > 0 ? config.credentialId : null;
      const effectiveModelId = explicitSelection
        ? config.providerId === selection.selectedProviderId &&
          normalizedCredentialId === selection.selectedCredentialId &&
          config.modelId === selection.selectedModelId
          ? config.modelId
          : null
        : resolveModelForResolvedProvider(
            config.providerId,
            config.modelId,
            providerModels,
            visibleModelIds,
          );
      if (!effectiveModelId) {
        throw new Error(
          explicitSelection
            ? "The selected provider, credential, or model is unavailable. Select an available option and retry."
            : `No visible model is selected for provider "${config.providerId}". Select at least one visible model and retry.`,
        );
      }

      const resolvedConfig = {
        ...config,
        credentialId: normalizedCredentialId ?? "",
        modelId: effectiveModelId,
      } satisfies ProviderResolution;

      // A run-scope switch or a newer picker choice may have happened while
      // the provider request was in flight. Return this request's result to
      // its caller, but never let it overwrite the newer canonical selection.
      if (
        this.isRunScopeEpochStale("resolveForChat", epoch) ||
        this.currentResolveSelectionKey() !== selectionKey
      ) {
        return resolvedConfig;
      }

      this.setState({
        lastResolvedConfig: resolvedConfig,
        selectedProviderId: config.providerId,
        selectedCredentialId: normalizedCredentialId,
        selectedModelId: effectiveModelId,
        axisQuota:
          config.providerId === "axis" && config.quota
            ? {
                used: config.quota.used,
                limit: config.quota.limit,
                resetsAt: config.quota.resetsAt,
              }
            : null,
      });
      this.lastResolveSelectionKey = selectionKey;

      this.log("[resolveForChat] Success", {
        providerId: config.providerId,
        modelId: effectiveModelId,
      });
      return resolvedConfig;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to resolve provider configuration";
      this.log("[resolveForChat] Error", { error: message });
      throw error;
    }
  }

  /**
   * Toggle model visibility for a provider and persist to backend
   */
  toggleModelVisibility(providerId: string, modelId: string): void {
    const inventory = this.state.manageProviderModels[providerId] ?? this.state.providerModels[providerId] ?? [];
    const ids = new Set(this.state.visibleModelIds[providerId] ?? inventory
      .filter(model => (model.availability ?? "available") === "available")
      .map(model => model.id));
    if (!ids.delete(modelId)) ids.add(modelId);
    this.setProviderVisibleModels(providerId, [...ids]);
  }

  setProviderVisibleModels(providerId: string, modelIds: string[]): void {
    const next = { ...this.state.visibleModelIds, [providerId]: new Set(modelIds) };
    this.applyVisibility(providerId, next);
    void this.updatePreferences({ visibleModelIds: serializeVisibleModelIds(next) }).catch(() => {
      // Only roll back the latest optimistic snapshot. A later full save also
      // includes earlier edits, and may still succeed.
      if (this.state.visibleModelIds !== next) return;
      this.applyVisibility(providerId, this.hydrateVisibleModelIds(this.state.preferences),
        "Couldn’t save model visibility. Restored the last saved settings.");
    });
  }

  private applyVisibility(
    providerId: string,
    visibleModelIds: Record<string, Set<string>>,
    visibilitySaveError?: string,
  ): void {
    const providerModels = {
      ...this.state.providerModels,
      [providerId]: this.syncPickerModelsWithVisibleManagedModels(
        providerId, this.state.providerModels[providerId] ?? [], visibleModelIds,
      ),
    };
    const selection = deriveConnectedSelection({
      catalog: this.state.catalog,
      credentials: this.state.credentials,
      preferences: this.state.preferences,
      providerModels,
      visibleModelIds,
      selectedProviderId: this.state.selectedProviderId,
      selectedCredentialId: this.state.selectedCredentialId,
      selectedModelId: this.state.selectedModelId,
      hasExplicitSessionSelection: this.hasExplicitSessionSelection,
    });
    const { selectedProviderId, selectedModelId } = selection;
    const hidden = selectedProviderId && selectedModelId &&
      visibleModelIds[selectedProviderId]?.has(selectedModelId) === false;
    this.setState({
      ...selection, providerModels, visibleModelIds, visibilitySaveError,
      error: hidden ? HIDDEN_SELECTION : this.state.error === HIDDEN_SELECTION ? null : this.state.error,
    });
  }

  /**
   * Clear error state
   */
  clearError(): void {
    this.setState({ error: null });
  }

  /**
   * Reset store to initial state
   */
  reset(): void {
    this.resetAll();
  }

  resetRunScope(preserveSelection = false): void {
    this.runScopeEpoch += 1;
    this.clearInflightByScope("run");
    this.lastResolveSelectionKey = null;
    this.state = {
      ...this.state,
      ...createInitialRunScopedState(),
      ...(preserveSelection
        ? {
            selectedProviderId: this.state.selectedProviderId,
            selectedCredentialId: this.state.selectedCredentialId,
            selectedModelId: this.state.selectedModelId,
          }
        : {}),
      error: null,
    };
    this.emit();
  }

  resetAll(): void {
    this.workspaceEpoch += 1;
    this.runScopeEpoch += 1;
    this.inflight.clear();
    this.bootstrapPromise = null;
    this.lastResolveSelectionKey = null;
    this.activeRunId = null;
    this.activeWorkspaceId = null;
    this.activeSessionId = null;
    this.hasExplicitSessionSelection = false;
    this.state = createInitialStoreState();
    this.emit();
  }

  /**
   * Internal state setter with notification
   */
  private setState(partial: Partial<ProviderStoreState>): void {
    const shouldInvalidateResolution = this.shouldInvalidateResolution(partial);
    const nextPartial =
      shouldInvalidateResolution && partial.lastResolvedConfig === undefined
        ? { ...partial, lastResolvedConfig: null, axisQuota: null }
        : partial;
    if (shouldInvalidateResolution) {
      this.lastResolveSelectionKey = null;
    }
    this.state = { ...this.state, ...nextPartial };
    this.emit();
  }

  /**
   * Emit state change to all listeners
   */
  private emit(): void {
    this.listeners.forEach((listener) => listener(this.getState()));
  }

  /**
   * Internal logging helper
   */
  private log(message: string, context?: unknown): void {
    if (this.enableLogging) {
      console.log(`[ProviderStore] ${message}`, context);
    }
  }

  private shouldInvalidateResolution(
    partial: Partial<ProviderStoreState>,
  ): boolean {
    return (
      partial.catalog !== undefined ||
      partial.credentials !== undefined ||
      partial.preferences !== undefined ||
      partial.providerModels !== undefined ||
      partial.providerModelsMetadata !== undefined ||
      partial.providerModelsPage !== undefined ||
      partial.selectedProviderId !== undefined ||
      partial.selectedCredentialId !== undefined ||
      partial.selectedModelId !== undefined
    );
  }

  private buildResolveSelectionKey(
    selection: ProviderSelectionSnapshot,
  ): string {
    return [
      selection.selectedProviderId ?? "none",
      selection.selectedCredentialId ?? "none",
      selection.selectedModelId ?? "none",
    ].join("|");
  }

  private currentResolveSelectionKey(): string {
    return this.buildResolveSelectionKey(
      deriveConnectedSelection({
        catalog: this.state.catalog,
        credentials: this.state.credentials,
        preferences: this.state.preferences,
        providerModels: this.state.providerModels,
        visibleModelIds: this.state.visibleModelIds,
        selectedProviderId: this.state.selectedProviderId,
        selectedCredentialId: this.state.selectedCredentialId,
        selectedModelId: this.state.selectedModelId,
        hasExplicitSessionSelection: this.hasExplicitSessionSelection,
      }),
    );
  }

  private getExplicitSelectionUnavailableReason(): string | null {
    if (!this.hasExplicitSessionSelection) return null;
    const { selectedProviderId, selectedCredentialId, selectedModelId } =
      this.state;
    if (!selectedProviderId || !selectedCredentialId || !selectedModelId) {
      return "Your selected provider configuration is unavailable. Choose a connected provider and model.";
    }
    const credential = this.state.credentials.find(
      (item) => item.credentialId === selectedCredentialId,
    );
    if (!credential || credential.providerId !== selectedProviderId || !isConnectedCredential(credential)) {
      return "Your selected credential is unavailable. Choose a connected credential.";
    }
    const visibleModels = this.state.visibleModelIds[selectedProviderId];
    if (visibleModels && !visibleModels.has(selectedModelId)) {
      return "Your selected model is hidden. Choose a visible model before sending.";
    }
    return null;
  }

  private persistSessionScopedSelection(
    selection: ProviderSelectionSnapshot,
  ): void {
    if (!this.activeSessionId) {
      return;
    }
    writeSessionScopedSelection(this.activeSessionId, selection);
  }

  private trackInflight(
    key: string,
    promise: Promise<unknown>,
    scope: InflightScope,
  ): void {
    this.inflight.set(key, {
      promise,
      scope,
    });
  }

  private clearInflightByScope(scope: InflightScope): void {
    for (const [key, request] of this.inflight.entries()) {
      if (request.scope === scope) {
        this.inflight.delete(key);
      }
    }
  }

  private resolveLoadOptions(
    providerId: string,
    options: LoadProviderModelsOptions,
  ): ResolvedLoadProviderModelsOptions {
    const pageState = this.state.providerModelsPage[providerId];
    const surface = options.surface ?? "picker";
    const append = options.append ?? false;
    // Use the same inventory policy as Desktop, including on refresh. A
    // previous provider's "popular" view can truncate a new model search.
    const complete = shouldLoadCompletePickerInventory({
      providerId, surface, append, cursor: options.cursor, view: "all",
    });
    return {
      view: options.view ?? (complete ? "all" : pageState?.view ?? this.state.selectedModelView),
      cursor: options.cursor,
      surface,
      limit: options.limit ?? 50,
      append,
    };
  }

  private syncPickerModelsWithVisibleManagedModels(
    providerId: string,
    pickerModels: ProviderModelOption[],
    visibleModelIds: Record<string, Set<string>>,
    manageModelsOverride?: ProviderModelOption[],
  ): ProviderModelOption[] {
    return includeManagedPickerModels(
      pickerModels,
      manageModelsOverride ?? this.state.manageProviderModels[providerId] ?? [],
      visibleModelIds[providerId],
    );
  }

  private isWorkspaceEpochStale(operation: string, epoch: number): boolean {
    if (epoch === this.workspaceEpoch) {
      return false;
    }
    this.log(`[${operation}] skipping stale workspace async result`, {
      operationEpoch: epoch,
      currentEpoch: this.workspaceEpoch,
    });
    return true;
  }

  private isRunScopeEpochStale(operation: string, epoch: number): boolean {
    if (epoch === this.runScopeEpoch) {
      return false;
    }
    this.log(`[${operation}] skipping stale run-scoped async result`, {
      operationEpoch: epoch,
      currentEpoch: this.runScopeEpoch,
    });
    return true;
  }
}

function serializeVisibleModelIds(
  visibleModelIds: Record<string, Set<string>>,
): Record<string, string[]> {
  const visibleModelIdsRecord: Record<string, string[]> = {};
  for (const [providerId, modelSet] of Object.entries(visibleModelIds)) {
    visibleModelIdsRecord[providerId] = Array.from(modelSet);
  }
  return visibleModelIdsRecord;
}

function createInitialStoreState(): ProviderStoreState {
  return {
    ...createInitialWorkspaceGlobalState(),
    ...createInitialRunScopedState(),
    ...createInitialOperationalState(),
  };
}

function createInitialWorkspaceGlobalState(): ProviderWorkspaceGlobalState {
  return {
    catalog: [],
    credentials: [],
    preferences: null,
    providerModels: {},
    manageProviderModels: {},
    providerModelsMetadata: {},
    providerModelsPage: {},
    visibleModelIds: {},
  };
}

function createInitialRunScopedState(): ProviderRunScopedState {
  return {
    selectedProviderId: null,
    selectedCredentialId: null,
    selectedModelId: null,
    lastResolvedConfig: null,
    axisQuota: null,
  };
}

function createInitialOperationalState(): ProviderOperationalState {
  return {
    status: "idle",
    error: null,
    isValidating: false,
    loadingModelsForProviderId: null,
    loadingManageModelsForProviderIds: {},
    selectedModelView: "popular",
    refreshingModelsForProviderId: null,
  };
}

function hasWorkspaceGlobalState(state: ProviderStoreState): boolean {
  return (
    state.catalog.length > 0 ||
    state.credentials.length > 0 ||
    state.preferences !== null ||
    Object.keys(state.providerModels).length > 0 ||
    Object.keys(state.visibleModelIds).length > 0
  );
}

function mergeModelsById(
  existingModels: ProviderModelOption[],
  nextModels: ProviderModelOption[],
): ProviderModelOption[] {
  if (existingModels.length === 0) {
    return [...nextModels];
  }
  const merged = [...existingModels];
  const knownIds = new Set(existingModels.map((model) => model.id));
  for (const model of nextModels) {
    if (knownIds.has(model.id)) {
      continue;
    }
    knownIds.add(model.id);
    merged.push(model);
  }
  return merged;
}
