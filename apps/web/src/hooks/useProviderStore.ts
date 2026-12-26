/**
 * useProviderStore Hook
 *
 * React hook for consuming provider store state and actions.
 * Automatically initializes store on first use and subscribes to updates.
 *
 * Usage:
 *   const { credentials, connectCredential } = useProviderStore();
 *
 *   useEffect(() => {
 *     if (credentials.length === 0) {
 *       store.bootstrap();
 *     }
 *   }, []);
 */

import { useEffect, useState, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useForegroundRefresh } from "@legioncode/client-ui";
import {
  ProviderStore,
  ProviderStoreState,
  ConnectCredentialRequest,
  LoadProviderModelsOptions,
  SessionSelectionRequest,
} from "../services/provider/ProviderStore.js";
import {
  type BYOKPreferencesUpdateRequest,
  BYOKResolution as ProviderResolution,
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
} from "@repo/shared-types";
import type {
  ProviderModelDiscoveryView,
  ProviderModelOption,
} from "../services/api/providerClient.js";
import { useAuth } from "../contexts/AuthContext";
import { useOptionalRunContext } from "./useRunContext";
import { isCanonicalRunId } from "../lib/run-id.js";

/**
 * useProviderStore Hook
 *
 * Returns current store state and bound action methods.
 * Automatically subscribes to state changes.
 */
type UseProviderStoreResult = ProviderStoreState & {
  bootstrap: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  credentialScopeKey?: string;
  connectCredential: (req: ConnectCredentialRequest) => Promise<void>;
  disconnectCredential: (credentialId: string) => Promise<void>;
  validateCredential: (
    credentialId: string,
    mode: "format" | "live",
  ) => Promise<void>;
  loadProviderModels: (
    providerId: string,
    options?: LoadProviderModelsOptions,
  ) => Promise<ProviderModelOption[]>;
  loadManageProviderModels: (
    providerId: string,
    limit?: number,
  ) => Promise<ProviderModelOption[]>;
  loadMoreProviderModels: (
    providerId: string,
  ) => Promise<ProviderModelOption[]>;
  ensureProviderModelsFresh: (
    providerId: string,
  ) => Promise<ProviderModelOption[]>;
  refreshProviderModels: (providerId: string) => Promise<void>;
  setModelView: (view: ProviderModelDiscoveryView) => Promise<void>;
  updatePreferences: (partial: BYOKPreferencesUpdateRequest) => Promise<void>;
  setSelection: (
    providerId: string,
    credentialId: string,
    modelId?: string,
  ) => void;
  applySessionSelection: (
    request: SessionSelectionRequest,
  ) => Promise<ProviderResolution>;
  prepareForChat: () => Promise<void>;
  resolveForChat: () => Promise<ProviderResolution>;
  toggleModelVisibility: (providerId: string, modelId: string) => void;
  setProviderVisibleModels: (providerId: string, modelIds: string[]) => void;
  clearError: () => void;
  reset: () => void;
};

export function useProviderStore(
  runIdOverride?: string,
  sessionIdOverride?: string,
  workspaceIdOverride?: string | null,
): UseProviderStoreResult {
  const store = ProviderStore.getInstance();
  const { runId: contextRunId, sessionId: contextSessionId } =
    useOptionalRunContext();
  const runId = runIdOverride ?? contextRunId;
  const sessionId = sessionIdOverride ?? contextSessionId;
  const [state, setState] = useState<ProviderStoreState>(store.getState());
  const scopedState = sessionId ? store.getStateForSession(sessionId) : state;

  const auth = useAuth();
  const accountId = auth.isAuthenticated && auth.hasVerifiedSession && !auth.isLoading && !auth.sessionCheckError
    ? auth.user?.id : undefined;
  const activeWorkspaceId = store.getActiveWorkspaceId();
  const workspaceId = workspaceIdOverride === undefined ? activeWorkspaceId : workspaceIdOverride;
  const credentialScope = useMemo(() =>
    accountId && workspaceId && activeWorkspaceId === workspaceId
      ? { accountId, workspaceId, runId, sessionId }
      : null,
  [accountId, activeWorkspaceId, workspaceId, runId, sessionId]);
  const liveCredentialScope = useRef<typeof credentialScope>(null);
  useLayoutEffect(() => {
    liveCredentialScope.current = credentialScope;
    return () => {
      if (liveCredentialScope.current === credentialScope) liveCredentialScope.current = null;
    };
  }, [credentialScope]);

  const refresh = useCallback(async () => {
    if (!accountId || !workspaceId || store.getActiveWorkspaceId() !== workspaceId) return;
    try {
      await store.bootstrap(accountId);
    } catch {
      // The store publishes the scoped error to Settings and the composer.
    }
  }, [accountId, store, workspaceId]);
  useForegroundRefresh({ enabled: Boolean(accountId && workspaceIdOverride), refresh });

  useEffect(() => {
    // Subscribe to store changes
    const unsubscribe = store.subscribe((newState) => {
      setState(newState);
    });

    return unsubscribe;
  }, [store]);

  useEffect(() => {
    // Only the authenticated workspace binding owns the transport scope.
    // Chat consumers can have a locally generated run ID before admission.
    if (workspaceIdOverride === undefined) return;
    const workspaceChanged = store.setActiveWorkspaceId(workspaceIdOverride);
    if (!workspaceIdOverride) return;
    if (sessionId) store.setActiveSessionId(sessionId);
    const needsRunBootstrap = isCanonicalRunId(runId)
      ? store.setActiveRunId(runId)
      : false;
    if (runId === null) store.clearActiveRunId();
    if (workspaceChanged || needsRunBootstrap) {
      store.bootstrap().catch((error) => {
        console.error("[provider/store] bootstrap failed", error);
      });
    }
  }, [runId, sessionId, store, workspaceIdOverride]);

  const bootstrap = useCallback(() => store.bootstrap(), [store]);
  const connectCredential = useCallback(
    async (req: ConnectCredentialRequest) => {
      if (req.cloudStorageConsent !== CLOUD_PROVIDER_KEY_STORAGE_CONSENT)
        throw new Error("Accept encrypted storage before saving a provider key for cloud runs.");
      if (!credentialScope || liveCredentialScope.current !== credentialScope ||
          store.getActiveWorkspaceId() !== credentialScope.workspaceId)
        throw new Error("Provider setup needs the current signed-in workspace. Reopen settings and try again.");
      await store.connectCredential(req);
    },
    [credentialScope, store],
  );
  const disconnectCredential = useCallback(
    (credentialId: string) => store.disconnectCredential(credentialId),
    [store],
  );
  const validateCredential = useCallback(
    (credentialId: string, mode: "format" | "live") =>
      store.validateCredential(credentialId, mode),
    [store],
  );
  const loadProviderModels = useCallback(
    (providerId: string, options?: LoadProviderModelsOptions) =>
      store.loadProviderModels(providerId, options),
    [store],
  );
  const loadManageProviderModels = useCallback(
    (providerId: string, limit?: number) =>
      store.loadManageProviderModels(providerId, limit),
    [store],
  );
  const loadMoreProviderModels = useCallback(
    (providerId: string) => store.loadMoreProviderModels(providerId),
    [store],
  );
  const ensureProviderModelsFresh = useCallback(
    (providerId: string) => store.ensureProviderModelsFresh(providerId),
    [store],
  );
  const refreshProviderModels = useCallback(
    (providerId: string) => store.refreshProviderModels(providerId),
    [store],
  );
  const setModelView = useCallback(
    (view: ProviderModelDiscoveryView) => store.setModelView(view),
    [store],
  );
  const updatePreferences = useCallback(
    (partial: BYOKPreferencesUpdateRequest) => store.updatePreferences(partial),
    [store],
  );
  const setSelection = useCallback(
    (providerId: string, credentialId: string, modelId?: string) =>
      store.setSelection(providerId, credentialId, modelId),
    [store],
  );
  const applySessionSelection = useCallback(
    (request: SessionSelectionRequest) => store.applySessionSelection(request),
    [store],
  );
  const prepareForChat = useCallback(async () => {
    if (runId && sessionId) await store.prepareForChat(runId, sessionId);
  }, [runId, sessionId, store]);
  // Admission may await the hosted lead before resolving Native. A newer
  // picker choice must never redirect a previously confirmed message.
  const { selectedProviderId, selectedModelId, selectedCredentialId } = scopedState;
  const resolveForChat = useCallback(async () => {
    const resolved = await store.resolveForChat();
    if (selectedProviderId && selectedModelId && selectedCredentialId &&
        (store.getActiveWorkspaceId() !== activeWorkspaceId || resolved.providerId !== selectedProviderId ||
          resolved.modelId !== selectedModelId || resolved.credentialId !== selectedCredentialId)) {
      throw new Error("The chat model or account changed. Review the selection before sending.");
    }
    return resolved;
  }, [store, activeWorkspaceId, selectedProviderId, selectedModelId, selectedCredentialId]);
  const toggleModelVisibility = useCallback(
    (providerId: string, modelId: string) =>
      store.toggleModelVisibility(providerId, modelId),
    [store],
  );
  const setProviderVisibleModels = useCallback(
    (providerId: string, modelIds: string[]) =>
      store.setProviderVisibleModels(providerId, modelIds),
    [store],
  );
  const clearError = useCallback(() => store.clearError(), [store]);
  const reset = useCallback(() => store.reset(), [store]);

  return {
    ...scopedState,
    credentialScopeKey: credentialScope ? JSON.stringify(credentialScope) : undefined,
    bootstrap,
    refreshProviders: refresh,
    connectCredential,
    disconnectCredential,
    validateCredential,
    loadProviderModels,
    loadManageProviderModels,
    loadMoreProviderModels,
    ensureProviderModelsFresh,
    refreshProviderModels,
    setModelView,
    updatePreferences,
    setSelection,
    applySessionSelection,
    prepareForChat,
    resolveForChat,
    toggleModelVisibility,
    setProviderVisibleModels,
    clearError,
    reset,
  };
}
