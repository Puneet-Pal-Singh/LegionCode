import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  assertProviderModelDiscoveryAvailable,
  deriveSelectionSnapshot,
  sameHostedProviderSettings,
  includeManagedPickerModels,
  loadCompletePickerInventory,
  loadManageProviderModelInventory,
  PROVIDER_MODEL_CACHE_MAX_AGE_MS,
  shouldLoadCompletePickerInventory,
  type AppServerClient,
  type ProviderSelectionSnapshot,
} from "@legioncode/sdk";
import { HostedSessionParamsSchema, RunIdSchema } from "@repo/platform-protocol";
import { CLOUD_PROVIDER_KEY_STORAGE_CONSENT, type BYOKCredential, type BYOKPreference, type BYOKResolution, type ProviderRegistryEntry } from "@repo/shared-types";
import type { ProviderSettingsCredential, ProviderSettingsModel, ProviderSettingsPort } from "@legioncode/client-ui";
import { useForegroundRefresh } from "@legioncode/client-ui";
import { HostedRequestScopeSchema, type HostedRequestScope } from "../../shared/hosted-request";
import { copyDeviceKeyToCloud, deviceProvidersForCloud, readDeviceProviders, type DeviceKeyInventory } from "./deviceCloudKeys";

export type DesktopHostedProviderBinding = HostedRequestScope & {
  workspaceId: string;
  runId?: string;
  sessionId?: string;
};
type Page = Awaited<ReturnType<AppServerClient["getProviderModels"]>>;
type Snapshot = {
  status: ProviderSettingsPort["status"];
  error: string | null;
  visibilityEdits: Record<string, string[]>;
  visibilitySaveError?: string;
  catalog: ProviderRegistryEntry[];
  credentials: BYOKCredential[];
  savedKeys: BYOKCredential[];
  device?: DeviceKeyInventory;
  copyingProviderId?: string;
  copyError?: string;
  preferences: BYOKPreference | null;
  pages: Record<string, Page>;
  manageModels: Record<string, Page["models"]>;
  loadingModels: Record<string, boolean>;
  loadingManageModels: Record<string, boolean>;
  selected: ProviderSelectionSnapshot;
  resolution: BYOKResolution | null;
};
type Scope = {
  client: AppServerClient;
  binding: Readonly<DesktopHostedProviderBinding>;
  snapshot: Snapshot;
  revision: number;
  reads: Map<string, Promise<ProviderSettingsModel[]>>;
  writes: Promise<void>;
  visibilityQueued: boolean;
  explicitSelection: boolean;
  pickerVersions: Map<string, number>;
};
const noSelection: ProviderSelectionSnapshot = {
  selectedProviderId: null, selectedCredentialId: null, selectedModelId: null,
};
function emptySnapshot(): Snapshot {
  return { status: "loading", error: null, catalog: [], credentials: [], savedKeys: [], preferences: null,
    visibilityEdits: {}, pages: {}, manageModels: {}, loadingModels: {}, loadingManageModels: {}, selected: noSelection, resolution: null };
}
function visibleModels(preferences: BYOKPreference | null): Record<string, Set<string>> {
  return Object.fromEntries(Object.entries(preferences?.visibleModelIds ?? {}).map(([id, models]) => [id, new Set(models)]));
}
function selectionUnavailableReason(snapshot: Snapshot, selected: ProviderSelectionSnapshot): string | null {
  const { selectedProviderId: providerId, selectedCredentialId: credentialId, selectedModelId: modelId } = selected;
  if (!providerId || !credentialId || !modelId) return "Select a connected provider and model before sending.";
  if (!snapshot.credentials.some((item) => item.providerId === providerId && item.credentialId === credentialId))
    return "The selected hosted credential is unavailable.";
  const visible = visibleModels(snapshot.preferences)[providerId];
  const model = snapshot.pages[providerId]?.models.find((item) => item.id === modelId);
  return !model || (model.availability !== undefined && model.availability !== "available") ||
    (visible && !visible.has(modelId)) || snapshot.visibilityEdits[providerId]?.includes(modelId) === false
    ? "The selected hosted model is unavailable or hidden." : null;
}
function reasoningSelection(snapshot: Snapshot) {
  const selected = snapshot.selected;
  if (snapshot.status !== "ready" || selectionUnavailableReason(snapshot, selected) ||
      snapshot.loadingModels[selected.selectedProviderId ?? ""]) return null;
  const model = snapshot.pages[selected.selectedProviderId!]?.models.find((item) => item.id === selected.selectedModelId);
  const route = model?.runtimeRoute;
  if (!model) return null;
  return { key: JSON.stringify([selected.selectedProviderId, selected.selectedCredentialId, selected.selectedModelId,
    route?.providerId ?? null, route?.modelId ?? null, route?.transport ?? null, route?.endpoint ?? null]),
    efforts: model.capabilities?.reasoningEfforts ?? [] };
}

function verifyOwner(scope: Scope, value: { userId: string; workspaceId: string }): void {
  if (value.userId !== scope.binding.accountId || value.workspaceId !== scope.binding.workspaceId)
    throw new Error("Hosted provider response belongs to a different account or workspace.");
}

/** A scope-tagged presentation projection over hosted provider SDK commands. */
export function useDesktopHostedProviderSettings({ client, binding, enabled = true, viewActive, initialSelection }: {
  client: AppServerClient | null;
  binding: DesktopHostedProviderBinding | null;
  enabled?: boolean;
  viewActive: boolean;
  /** Exact prior selection supplied by the host's same-account welcome/session handoff. */
  initialSelection?: Pick<BYOKResolution, "providerId" | "credentialId" | "modelId"> | null;
}) {
  const scope = useMemo<Scope | null>(() => {
    if (!client || !binding || !enabled) return null;
    if (!binding.workspaceId.trim()) throw new Error("A hosted workspace is required.");
    if (binding.sessionId) HostedSessionParamsSchema.parse({ sessionId: binding.sessionId });
    const snapshot = emptySnapshot();
    if (initialSelection) snapshot.selected = {
      selectedProviderId: initialSelection.providerId, selectedCredentialId: initialSelection.credentialId,
      selectedModelId: initialSelection.modelId,
    };
    return { client, binding: Object.freeze({ ...HostedRequestScopeSchema.parse({
      target: binding.target, accountId: binding.accountId, generation: binding.generation,
    }), workspaceId: binding.workspaceId,
      runId: binding.runId === undefined ? undefined : RunIdSchema.parse(binding.runId), sessionId: binding.sessionId }),
      snapshot, revision: 0, reads: new Map(), writes: Promise.resolve(), visibilityQueued: false, explicitSelection: Boolean(initialSelection),
      pickerVersions: new Map() };
  }, [client, binding?.target, binding?.accountId, binding?.generation, binding?.workspaceId, binding?.runId, binding?.sessionId,
    enabled, initialSelection?.providerId, initialSelection?.credentialId, initialSelection?.modelId]);
  const active = useRef<Scope | null>(scope);
  const visible = useRef(viewActive);
  useLayoutEffect(() => { visible.current = viewActive; }, [viewActive]);
  const [read, setRead] = useState<{ scope: Scope; value: Snapshot } | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { if (active.current === scope) active.current = null; };
  }, [scope]);
  const requireCurrent = useCallback((expected = scope): Scope => {
    if (!expected || active.current !== expected) throw new DOMException("Hosted provider scope changed.", "AbortError");
    return expected;
  }, [scope]);
  const publish = useCallback((expected: Scope, patch: Partial<Snapshot>) => {
    requireCurrent(expected);
    expected.snapshot = { ...expected.snapshot, ...patch };
    // Project newly shown models from the verified inventory without rediscovery.
    if (patch.visibilityEdits || patch.pages || patch.manageModels) {
      const { pages, manageModels, preferences, visibilityEdits } = expected.snapshot;
      for (const [id, page] of Object.entries(pages)) {
        const ids = visibilityEdits[id] ?? preferences?.visibleModelIds[id];
        if (!ids || !manageModels[id]) continue;
        const models = includeManagedPickerModels(page.models, manageModels[id], new Set(ids));
        if (models.length !== page.models.length)
          expected.snapshot.pages = { ...expected.snapshot.pages, [id]: { ...page, models } };
      }
    }
    setRead({ scope: expected, value: expected.snapshot });
  }, [requireCurrent]);

  const loadPage = useCallback(async (expected: Scope, providerId: string,
    query: Parameters<AppServerClient["getProviderModels"]>[2], revision = expected.revision): Promise<Page> => {
    requireCurrent(expected);
    if (revision !== expected.revision) throw new DOMException("Hosted provider inventory changed.", "AbortError");
    const page = await expected.client.getProviderModels(providerId, expected.binding.runId, query);
    requireCurrent(expected);
    if (revision !== expected.revision || page.providerId !== providerId)
      throw new DOMException("Hosted provider inventory changed.", "AbortError");
    assertProviderModelDiscoveryAvailable(page);
    return page;
  }, [requireCurrent]);

  const pickerPage = useCallback(async (expected: Scope, providerId: string, preferences: BYOKPreference | null,
    selectedModelId?: string): Promise<Page> => {
    const revision = expected.revision;
    const load = (query: Parameters<AppServerClient["getProviderModels"]>[2]) => loadPage(expected, providerId, query, revision);
    const page = shouldLoadCompletePickerInventory({ providerId, view: "all", surface: "picker", append: false })
      ? await loadCompletePickerInventory({ providerId, loadPage: load })
      : await load({ view: "popular", surface: "picker", limit: 50 });
    const visible = visibleModels(preferences)[providerId];
    const availableIds = new Set<string>(page.models.map((model) => model.id));
    const missing = (selectedModelId !== undefined && !availableIds.has(selectedModelId)) ||
      [...(visible ?? [])].some((id) => !availableIds.has(id));
    const managed = missing ? await loadManageProviderModelInventory({ providerId, loadPage: load }) : null;
    return { ...page, models: includeManagedPickerModels(page.models, managed?.models ?? [], visible, selectedModelId) };
  }, [loadPage]);

  const resolveSelection = useCallback(async (expected: Scope, selected: ProviderSelectionSnapshot): Promise<BYOKResolution> => {
    requireCurrent(expected);
    const { selectedProviderId: providerId, selectedCredentialId: credentialId, selectedModelId: modelId } = selected;
    const unavailableReason = selectionUnavailableReason(expected.snapshot, selected);
    if (unavailableReason || !providerId || !credentialId || !modelId)
      throw new Error(unavailableReason ?? "Select a connected provider and model before sending.");
    const resolved = await expected.client.resolveProviderPreferences(expected.binding.runId, {
      providerId, credentialId, modelId, sessionId: expected.binding.sessionId,
    });
    requireCurrent(expected);
    if (resolved.providerId !== providerId || resolved.credentialId !== credentialId || resolved.modelId !== modelId)
      throw new Error("Hosted provider resolution changed the selected provider, credential or model.");
    const reason = selectionUnavailableReason(expected.snapshot, selected);
    if (reason) throw new Error(reason);
    return resolved;
  }, [requireCurrent]);

  const loadModels = useCallback((providerId: string, surface: "picker" | "manage", limit?: number): Promise<ProviderSettingsModel[]> => {
    const expected = requireCurrent();
    const revision = expected.revision;
    const key = `${revision}:${providerId}:${surface}:${limit ?? 150}`;
    const existing = expected.reads.get(key);
    if (existing) return existing;
    if (!expected.snapshot.credentials.some((credential) => credential.providerId === providerId))
      return Promise.reject(new Error("Connect this hosted provider before discovering models."));
    const loadingKey = surface === "manage" ? "loadingManageModels" : "loadingModels";
    const pickerVersion = (expected.pickerVersions.get(providerId) ?? 0) + 1;
    if (surface === "picker") expected.pickerVersions.set(providerId, pickerVersion);
    publish(expected, { [loadingKey]: { ...expected.snapshot[loadingKey], [providerId]: true } });
    const pending = (async () => {
      const page = surface === "manage"
        ? await loadManageProviderModelInventory({ providerId, limit, loadPage: (query) => loadPage(expected, providerId, query, revision) })
        : await pickerPage(expected, providerId, expected.snapshot.preferences,
          expected.snapshot.selected.selectedProviderId === providerId ? expected.snapshot.selected.selectedModelId ?? undefined : undefined);
      requireCurrent(expected);
      if (revision !== expected.revision || (surface === "picker" && expected.pickerVersions.get(providerId) !== pickerVersion))
        throw new DOMException("Hosted provider inventory changed.", "AbortError");
      publish(expected, surface === "manage"
        ? { manageModels: { ...expected.snapshot.manageModels, [providerId]: page.models } }
        : { pages: { ...expected.snapshot.pages, [providerId]: page } });
      return page.models;
    })().catch((error: unknown) => {
      if (active.current === expected && revision === expected.revision &&
          (surface === "manage" || expected.pickerVersions.get(providerId) === pickerVersion))
        publish(expected, { error: "Hosted model discovery could not be completed. Retry discovery." });
      throw error;
    }).finally(() => {
      if (expected.reads.get(key) === pending) expected.reads.delete(key);
      if (active.current === expected && revision === expected.revision &&
          (surface === "manage" || expected.pickerVersions.get(providerId) === pickerVersion))
        publish(expected, { [loadingKey]: { ...expected.snapshot[loadingKey], [providerId]: false } });
    });
    expected.reads.set(key, pending);
    return pending;
  }, [requireCurrent, publish, loadPage, pickerPage]);

  const reload = useCallback(async (foreground = false): Promise<void> => {
    const expected = requireCurrent();
    const resetInventory = () => {
      expected.revision++;
      expected.reads.clear();
      publish(expected, { status: "loading", error: null, resolution: null, loadingModels: {}, loadingManageModels: {} });
    };
    if (!foreground) resetInventory();
    const readRevision = expected.revision;
    const [catalog, credentials, preferences] = await Promise.all([
      expected.client.getProviderCatalog(expected.binding.runId),
      expected.client.listProviderCredentials(expected.binding.runId),
      expected.client.readProviderPreferences(expected.binding.runId),
    ]);
    requireCurrent(expected);
    if (readRevision !== expected.revision) throw new DOMException("Hosted provider inventory changed.", "AbortError");
    verifyOwner(expected, preferences);
    for (const credential of credentials) verifyOwner(expected, credential);
    const savedKeys = credentials.filter(item => item.deletedAt === null);
    if (foreground) {
      const { snapshot } = expected;
      if (snapshot.status === "ready" && !snapshot.error && sameHostedProviderSettings(
        { credentials: snapshot.savedKeys, preferences: snapshot.preferences },
        { credentials: savedKeys, preferences },
      )) return;
      resetInventory();
    }
    const revision = expected.revision;
    const connected = savedKeys.filter(item => item.status === "connected");
    // Selection chooses a provider from the verified catalog and credentials.
    // Only that provider's picker page is needed to resolve its actual model.
    const selectionInput = { catalog, credentials: connected, preferences,
      visibleModelIds: visibleModels(preferences), ...(expected.explicitSelection ? expected.snapshot.selected : noSelection),
      hasExplicitSessionSelection: expected.explicitSelection };
    const preferred = deriveSelectionSnapshot({ ...selectionInput, providerModels: {} });
    const primary = preferred.selectedProviderId;
    publish(expected, { catalog, savedKeys, credentials: connected, preferences, pages: {}, manageModels: {}, selected: preferred, copyError: undefined });
    const ids = new Set<string>(connected.map(({ providerId }) => providerId));
    const primaryRead = primary && ids.delete(primary) ? loadModels(primary, "picker") : null;
    // loadModels owns in-flight deduplication, errors and revision checks.
    for (const id of ids) void loadModels(id, "picker").catch(() => undefined);
    await primaryRead?.catch(() => undefined);
    requireCurrent(expected);
    if (revision !== expected.revision) throw new DOMException("Hosted provider inventory changed.", "AbortError");
    const selected = deriveSelectionSnapshot({ ...selectionInput,
      providerModels: primary ? { [primary]: expected.snapshot.pages[primary]?.models ?? [] } : {} });
    publish(expected, { selected, status: "ready" });
    if (selected.selectedProviderId && selected.selectedCredentialId && selected.selectedModelId) {
      const stillSelected = () => revision === expected.revision && expected.snapshot.selected === selected;
      try {
        const resolution = await resolveSelection(expected, selected);
        if (stillSelected() && !selectionUnavailableReason(expected.snapshot, selected)) publish(expected, { resolution });
      } catch (error) {
        requireCurrent(expected);
        if (!stillSelected()) throw new DOMException("Hosted provider inventory changed.", "AbortError");
        publish(expected, { resolution: null, error: "The selected hosted provider or model is unavailable. Choose another model or reconnect the provider." });
      }
    }
  }, [requireCurrent, publish, loadModels, resolveSelection]);
  useEffect(() => {
    if (!scope) return;
    void reload().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (active.current === scope) publish(scope, { status: "error", error: "Hosted provider configuration could not be loaded. Retry provider setup." });
    });
  }, [scope, reload, publish]);

  const write = useCallback(<T,>(operation: (expected: Scope) => Promise<T>): Promise<T> => {
    const expected = requireCurrent();
    const pending = expected.writes.then(async () => {
      requireCurrent(expected);
      const result = await operation(expected);
      requireCurrent(expected);
      return result;
    });
    expected.writes = pending.then(() => undefined, () => undefined);
    return pending.catch((error: unknown) => {
      if (active.current === expected && !(error instanceof DOMException && error.name === "AbortError"))
        publish(expected, { status: expected.snapshot.status === "loading" ? "error" : expected.snapshot.status,
          error: "The hosted provider change could not be confirmed. Reload before retrying.", resolution: null });
      throw error;
    });
  }, [requireCurrent, publish]);

  // Serialize with credential and visibility writes so an old focus response
  // cannot replace a newer choice or invalidate its in-flight resolution.
  const refresh = useCallback(async (reason: "resume" | "poll" | "reselect") => {
    if (!scope || active.current !== scope || (scope.snapshot.status === "loading" && reason !== "reselect")) return;
    try {
      await write(() => reload(reason !== "reselect"));
    } catch (error) {
      if (active.current === scope && !(error instanceof DOMException && error.name === "AbortError"))
        publish(scope, { status: "error", error: "Hosted providers could not be refreshed. Retry provider setup.", resolution: null });
    }
  }, [scope, write, reload, publish]);
  useForegroundRefresh({ enabled: Boolean(scope), active: viewActive, refresh });

  // Looking up device metadata must never delay or invalidate Cloud model resolution.
  const inventoryRead = useRef(0);
  const refreshDevice = useCallback(async () => {
    if (!scope || active.current !== scope || !visible.current) return;
    const revision = ++inventoryRead.current;
    const device = await readDeviceProviders();
    if (active.current === scope && visible.current && revision === inventoryRead.current)
      publish(scope, { device });
  }, [scope, publish]);
  useEffect(() => {
    if (!scope) return;
    if (viewActive) void refreshDevice();
    else publish(scope, { device: undefined });
  }, [scope, viewActive, refreshDevice, publish]);
  useForegroundRefresh({ enabled: Boolean(scope) && viewActive, refresh: refreshDevice });

  const requestCopy = (providerId: string) => {
    if (!scope || active.current !== scope || !visible.current || scope.snapshot.copyingProviderId) return;
    publish(scope, { copyingProviderId: providerId, copyError: undefined });
    void write(async expected => {
      if (!visible.current || expected.snapshot.status !== "ready" ||
          !deviceProvidersForCloud(expected.snapshot).some(item => item.providerId === providerId))
        throw new DOMException("The device key is no longer available.", "AbortError");
      const credentialId = await copyDeviceKeyToCloud(expected.binding, providerId);
      requireCurrent(expected);
      await reload();
      requireCurrent(expected);
      if (!expected.snapshot.credentials.some(key => key.providerId === providerId && key.credentialId === credentialId))
        throw new Error("The Cloud connection is missing after refresh.");
    }).catch(() => {
      if (active.current === scope)
        publish(scope, { copyError: "Couldn’t confirm the Cloud key. Check the workspace’s saved keys before retrying." });
    }).finally(() => {
      if (active.current === scope) publish(scope, { copyingProviderId: undefined });
    });
  };

  const applySessionSelection = useCallback((request: Parameters<ProviderSettingsPort["applySessionSelection"]>[0],
    rememberForNewChats = request.rememberForNewChats ?? false) => write(async (expected) => {
    if (!request.credentialId) throw new Error("Select the exact hosted provider credential.");
    const selected = { selectedProviderId: request.providerId, selectedCredentialId: request.credentialId,
      selectedModelId: request.modelId ?? expected.snapshot.selected.selectedModelId };
    if (!expected.snapshot.pages[request.providerId]?.models.some((model) => model.id === selected.selectedModelId))
      await loadModels(request.providerId, "picker");
    const resolution = await resolveSelection(expected, selected);
    if (rememberForNewChats) {
      const preferences = await expected.client.updateProviderPreferences(expected.binding.runId, {
        defaultProviderId: resolution.providerId, defaultModelId: resolution.modelId,
      });
      requireCurrent(expected);
      verifyOwner(expected, preferences);
      if (preferences.defaultProviderId !== resolution.providerId || preferences.defaultModelId !== resolution.modelId)
        throw new Error("Cloud did not confirm the new chat model.");
      publish(expected, { preferences });
    }
    expected.explicitSelection = true;
    publish(expected, { selected, resolution, error: null });
    return resolution;
  }), [write, loadModels, resolveSelection, publish, requireCurrent]);
  const selectModel = useCallback(async (providerId: string, modelId: string): Promise<void> => {
    const expected = requireCurrent();
    const credentialId = expected.snapshot.credentials.find((item) => item.providerId === providerId &&
      item.credentialId === expected.snapshot.selected.selectedCredentialId)?.credentialId
      ?? expected.snapshot.credentials.find((item) => item.providerId === providerId)?.credentialId;
    if (!credentialId) throw new Error("Connect this hosted provider before selecting a model.");
    await applySessionSelection({ providerId, credentialId, modelId }, true);
  }, [requireCurrent, applySessionSelection]);
  const persistVisibility = useCallback((providerId: string, next: (expected: Scope) => string[]) => {
    const owner = requireCurrent();
    if (owner.snapshot.status !== "ready" || !owner.snapshot.preferences ||
        !owner.snapshot.credentials.some(key => key.providerId === providerId)) return;
    const ids = [...new Set(next(owner))];
    publish(owner, { visibilityEdits: { ...owner.snapshot.visibilityEdits, [providerId]: ids } });

    // Capture at queue execution so a burst needs at most one trailing write.
    if (owner.visibilityQueued) return;
    owner.visibilityQueued = true;
    void write(async expected => {
      expected.visibilityQueued = false;
      const { visibilityEdits, preferences, credentials, status } = expected.snapshot;
      const revision = expected.revision;
      const batch = Object.entries(visibilityEdits).filter(([id]) => credentials.some(key => key.providerId === id));
      try {
        if (status !== "ready" || !preferences || !batch.length)
          throw new Error("Hosted providers are unavailable.");
        const saved = await expected.client.updateProviderPreferences(expected.binding.runId, {
          visibleModelIds: { ...preferences.visibleModelIds, ...Object.fromEntries(batch) },
        });
        requireCurrent(expected);
        verifyOwner(expected, saved);
        if (revision !== expected.revision) throw new Error("Hosted provider inventory changed.");
        const remaining = { ...expected.snapshot.visibilityEdits };
        for (const [id, sent] of batch) {
          const confirmed = new Set(saved.visibleModelIds[id]);
          if (!saved.visibleModelIds[id] || confirmed.size !== sent.length || sent.some(model => !confirmed.has(model)))
            throw new Error("Hosted model visibility was not confirmed.");
          // A newer click replaces the array, even if it returns to the same IDs.
          if (remaining[id] === sent) delete remaining[id];
        }
        publish(expected, { preferences: saved, visibilityEdits: remaining,
          visibilitySaveError: Object.keys(remaining).length && !expected.visibilityQueued
            ? "Some model visibility changes are unsaved. Reconnect the provider to retry." : undefined });
      } catch {
        if (active.current === expected && !expected.visibilityQueued)
          publish(expected, { visibilitySaveError: "Model visibility changes are unsaved. Change visibility again to retry." });
        return;
      }
      const { selected, resolution } = expected.snapshot;
      if (resolution || !selected.selectedProviderId || !visibilityEdits[selected.selectedProviderId] ||
          selectionUnavailableReason(expected.snapshot, selected)) return;
      const version = expected.pickerVersions.get(selected.selectedProviderId);
      const resolved = await resolveSelection(expected, selected);
      if (revision === expected.revision && expected.snapshot.selected === selected &&
          expected.pickerVersions.get(selected.selectedProviderId) === version)
        publish(expected, { resolution: resolved });
    }).catch(() => undefined); // write reports resolution failures separately.
  }, [write, requireCurrent, publish, resolveSelection]);
  const updateVisibility = useCallback((providerId: string, ids: string[]) =>
    persistVisibility(providerId, () => [...ids]), [persistVisibility]);
  const current = read?.scope === scope ? read.value : null;
  const snapshot = current ?? emptySnapshot();
  const credentials = useMemo(() => snapshot.savedKeys.map(({ providerId, credentialId, admissionId, label, keyFingerprint, status }) =>
    ({ providerId, credentialId, admissionId, label, keyFingerprint, status })), [snapshot.savedKeys]);
  const preferences = useMemo(() => snapshot.preferences && ({
    ...snapshot.preferences, visibleModelIds: { ...snapshot.preferences.visibleModelIds, ...snapshot.visibilityEdits },
  }), [snapshot.preferences, snapshot.visibilityEdits]);
  const visibleModelIds = useMemo(() => visibleModels(preferences), [preferences]);
  const providerModels = useMemo(() => Object.fromEntries(
    Object.entries(snapshot.pages).map(([id, page]) => [id, page.models]),
  ), [snapshot.pages]);
  const loadManageProviderModels = useCallback((id: string, limit?: number) =>
    loadModels(id, "manage", limit), [loadModels]);
  const loadProviderModels = useCallback((id: string) => loadModels(id, "picker"), [loadModels]);
  const provider: ProviderSettingsPort = {
    status: scope ? snapshot.status : "idle", error: snapshot.error,
    credentialStorage: "cloud",
    deviceKeys: scope && viewActive && snapshot.status === "ready" ? {
      workspaceId: scope.binding.workspaceId,
      providers: deviceProvidersForCloud(snapshot),
      pendingProviderId: snapshot.copyingProviderId,
      error: snapshot.copyError ?? snapshot.device?.error,
      requestCopy,
    } : undefined,
    credentialScopeKey: scope ? JSON.stringify([
      scope.binding.target, scope.binding.accountId, scope.binding.generation,
      scope.binding.workspaceId, scope.binding.runId, scope.binding.sessionId,
    ]) : "cloud-unavailable",
    catalog: snapshot.catalog,
    credentials,
    providerModels,
    manageProviderModels: snapshot.manageModels,
    visibleModelIds,
    visibilitySaveError: snapshot.visibilitySaveError,
    loadingModelsForProviderId: Object.keys(snapshot.loadingModels).find((id) => snapshot.loadingModels[id]) ?? null,
    loadingManageModelsForProviderIds: snapshot.loadingManageModels,
    preferences, ...snapshot.selected,
    connectCredential: (request) => write(async (expected) => {
      if (request.cloudStorageConsent !== CLOUD_PROVIDER_KEY_STORAGE_CONSENT)
        throw new Error("Accept encrypted storage before saving a provider key for cloud runs.");
      const credential = await expected.client.connectProviderCredential(expected.binding.runId, request);
      requireCurrent(expected);
      verifyOwner(expected, credential);
      if (credential.providerId !== request.providerId || credential.deletedAt !== null || credential.status !== "connected")
        throw new Error("The provider did not confirm this connection.");
      await reload();
    }),
    disconnectCredential: (credential) => write(async (expected) => {
      await expected.client.disconnectProviderCredential(expected.binding.runId, requireCredential(expected, credential));
      requireCurrent(expected);
      if (credential.credentialId === expected.snapshot.selected.selectedCredentialId) {
        // Keep the explicit route unavailable until the user chooses its replacement.
        publish(expected, { resolution: null });
      }
      await reload();
    }),
    validateCredential: (credential, mode) => write(async (expected) => {
      const id = requireCredential(expected, credential);
      const result = await expected.client.validateProviderCredential(expected.binding.runId, id, { mode });
      requireCurrent(expected);
      if (result.credentialId !== id || !result.valid) throw new Error("Hosted credential validation failed.");
      await reload();
    }),
    loadProviderModels,
    loadManageProviderModels,
    applySessionSelection,
    toggleModelVisibility: (id, modelId) => {
      persistVisibility(id, (expected) => {
        const ids = new Set(expected.snapshot.visibilityEdits[id] ?? expected.snapshot.preferences?.visibleModelIds[id]
          ?? (expected.snapshot.manageModels[id] ?? expected.snapshot.pages[id]?.models ?? []).map((model) => model.id));
        if (ids.has(modelId)) ids.delete(modelId); else ids.add(modelId);
        return [...ids];
      });
    },
    setProviderVisibleModels: updateVisibility,
  };
  const refreshModels = useCallback(async (providerId: string): Promise<void> => {
    const expected = requireCurrent();
    await expected.client.refreshProviderModels(providerId, expected.binding.runId);
    requireCurrent(expected);
    await loadModels(providerId, "picker");
  }, [requireCurrent, loadModels]);
  const ensureModels = useCallback(async (providerId: string): Promise<void> => {
    const metadata = requireCurrent().snapshot.pages[providerId]?.metadata;
    const timestamp = Date.parse(metadata?.fetchedAt ?? "");
    if (!metadata || metadata.stale || !Number.isFinite(timestamp) || Date.now() - timestamp >= PROVIDER_MODEL_CACHE_MAX_AGE_MS)
      await refreshModels(providerId);
  }, [requireCurrent, refreshModels]);
  const loadMore = useCallback(async (providerId: string): Promise<ProviderSettingsModel[]> => {
    const expected = requireCurrent();
    const revision = expected.revision;
    const previous = expected.snapshot.pages[providerId];
    if (!previous?.page.hasMore) return previous?.models ?? [];
    if (!previous.page.nextCursor) throw new Error("Hosted model discovery did not provide its next page.");
    const key = `more:${revision}:${providerId}:${previous.page.nextCursor}`;
    const existing = expected.reads.get(key);
    if (existing) return existing;
    const pickerVersion = (expected.pickerVersions.get(providerId) ?? 0) + 1;
    expected.pickerVersions.set(providerId, pickerVersion);
    publish(expected, { loadingModels: { ...expected.snapshot.loadingModels, [providerId]: true } });
    const pending = (async () => {
      const page = await loadPage(expected, providerId, { view: previous.view, surface: "picker", limit: previous.page.limit, cursor: previous.page.nextCursor }, revision);
      if (expected.pickerVersions.get(providerId) !== pickerVersion)
        throw new DOMException("Hosted provider inventory changed.", "AbortError");
      if (page.page.hasMore && page.page.nextCursor === previous.page.nextCursor)
        throw new Error("Hosted model discovery repeated its continuation cursor.");
      const models = [...new Map([...previous.models, ...page.models].map((item) => [item.id, item])).values()];
      publish(expected, { pages: { ...expected.snapshot.pages, [providerId]: { ...page, models } } });
      return models;
    })().catch((error: unknown) => {
      if (active.current === expected && expected.revision === revision && expected.pickerVersions.get(providerId) === pickerVersion)
        publish(expected, { error: "More hosted provider models could not be loaded. Retry discovery." });
      throw error;
    }).finally(() => {
      if (expected.reads.get(key) === pending) expected.reads.delete(key);
      if (active.current === expected && expected.revision === revision && expected.pickerVersions.get(providerId) === pickerVersion)
        publish(expected, { loadingModels: { ...expected.snapshot.loadingModels, [providerId]: false } });
    });
    expected.reads.set(key, pending);
    return pending;
  }, [requireCurrent, loadPage, publish]);
  const selection = selectionUnavailableReason(snapshot, snapshot.selected) ? null : snapshot.resolution;
  return { provider, selection, reasoning: reasoningSelection(snapshot), reload, refresh, selectModel,
    resolveForSubmission: (reasoning?: { key: string; effort: string }) => write(async (expected) => {
      const assertReasoning = () => {
        const current = reasoningSelection(expected.snapshot);
        if (reasoning && (!current || current.key !== reasoning.key || !current.efforts.includes(reasoning.effort)))
          throw new Error("Hosted reasoning selection changed. Choose an available effort again.");
      };
      assertReasoning();
      const resolution = await resolveSelection(expected, expected.snapshot.selected);
      assertReasoning();
      publish(expected, { resolution, error: null });
      return resolution;
    }),
    picker: { pages: snapshot.pages, loadingModels: snapshot.loadingModels, refreshModels, ensureModels, loadMore },
    unavailableReason: !scope ? "Sign in and select a hosted workspace before choosing a provider."
      : snapshot.status !== "ready" ? "Loading hosted provider configuration…"
        : selection ? undefined : "Select an available hosted provider and model before sending.",
  };
}

function requireCredential(scope: Scope, credential: ProviderSettingsCredential): string {
  if (!credential.credentialId || !scope.snapshot.savedKeys.some((item) =>
    item.credentialId === credential.credentialId && item.providerId === credential.providerId))
    throw new Error("The hosted credential is unavailable in this workspace.");
  return credential.credentialId;
}
