import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  loadCompletePickerInventory,
  assertProviderModelDiscoveryAvailable,
  ProviderClientOperationError,
  loadManageProviderModelInventory,
  shouldLoadCompletePickerInventory,
  includeManagedPickerModels,
  type AppServerClient,
} from "@legioncode/sdk";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import {
  getLaunchSupportedProviders,
  ProviderIdSchema,
  type BYOKPreference,
  type ProviderConnectionConfig,
} from "@repo/shared-types";
import type {
  ProviderSettingsCredential,
  ProviderSettingsModel,
  ProviderSettingsPort,
} from "@legioncode/client-ui";
import type { DesktopCredentialResult, DesktopCredentialStatus } from "../../shared/desktop-api";

type CredentialScope = {
  credentialGeneration: Map<string, number>;
  importing: boolean;
  importRevision: number;
};
type Scope = {
  client: AppServerClient | null;
  credentials: CredentialScope;
  grant: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt"> | null;
  inventoryGeneration: Map<string, number>;
  modelReads: Map<string, Promise<ProviderSettingsModel[]>>;
  preferences: BYOKPreference | null;
  visibilityQueue: Promise<void>;
  visibilityPending: number;
};
type Selection = Awaited<ReturnType<AppServerClient["getProviderSelection"]>>;
const unsupportedValidation =
  "Protected credentials can be replaced or disconnected here; saved keys are never read into this UI.";
const legacyKeyRecovery =
  "If macOS denied access, quit and reopen Desktop before retrying.";
const localProviderCatalog = getLaunchSupportedProviders().filter((provider) =>
  provider.authModes.includes("api_key"),
);

function requireRuntime(scope: Scope): AppServerClient {
  if (!scope.client) throw new Error("Local model setup requires a running Desktop runtime.");
  return scope.client;
}

async function currentPreferenceScope(scope: Scope, assertCurrent: (scope: Scope) => void) {
  if (!scope.grant) throw new Error("A granted workspace is required for model visibility.");
  const grant = await requireRuntime(scope).getWorkspaceGrant();
  assertCurrent(scope);
  if (!grant || grant.readiness !== "ready" || grant.workspaceId !== scope.grant.workspaceId || grant.grantedAt !== scope.grant.grantedAt)
    throw new Error("Workspace access changed. Restore it before saving model visibility.");
  return { workspaceId: grant.workspaceId, grantedAt: grant.grantedAt };
}

/** Metadata projection and commands only; saved credential values stay in main. */
export function useDesktopProviderSettings(
  client: AppServerClient | null,
  enabled: boolean,
  onCredentialsChanged: () => void,
): ProviderSettingsPort {
  const active = useRef<Scope | null>(null);
  // Main owns the Desktop profile store even when the Local runtime restarts.
  const credentialScope = useMemo<CredentialScope | null>(() =>
    enabled ? { credentialGeneration: new Map(), importing: false, importRevision: 0 } : null, [enabled]);
  const [credentials, setCredentials] = useState<ProviderSettingsCredential[]>(
    [],
  );
  const [selection, setSelection] = useState<Selection>(null);
  const [preferences, setPreferences] = useState<BYOKPreference | null>(null);
  const [models, setModels] = useState<Record<string, ProviderSettingsModel[]>>(
    {},
  );
  const [manageModels, setManageModels] = useState<Record<string, ProviderSettingsModel[]>>({});
  const [manageLoading, setManageLoading] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<ProviderSettingsPort["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const [legacyImportAvailable, setLegacyImportAvailable] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<{ message: string; failed: boolean } | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [visibilitySaveError, setVisibilitySaveError] = useState<string | undefined>();
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  const [visibilityError, setVisibilityError] = useState<string | undefined>();

  const applyCredentialStatuses = useCallback((
    result: DesktopCredentialResult,
    scope: CredentialScope,
    generations: ReadonlyMap<string, number>,
  ): DesktopCredentialStatus[] => {
    if (!Array.isArray(result)) throw new Error("Saved provider status is unavailable.");
    const unchanged = (id: string) => scope.credentialGeneration.get(id) === generations.get(id);
    const statuses = result.filter((item) =>
      localProviderCatalog.some((entry) => entry.providerId === item.providerId));
    setCredentials((current) => [
      ...current.filter((item) => !unchanged(item.providerId)),
      ...statuses.filter((item) => item.status === "present" && unchanged(item.providerId)),
    ]);
    return statuses.filter((item) => unchanged(item.providerId));
  }, []);

  useLayoutEffect(() => {
    setCredentials([]);
    setLegacyImportAvailable(false);
    setImporting(false);
    setImportNotice(null);
    setError(null);
    if (!credentialScope) {
      setStatus("idle");
      return;
    }
    let observing = true;
    setStatus("loading");
    const generations = new Map(credentialScope.credentialGeneration);
    const importRevision = credentialScope.importRevision;
    const isCurrent = () => observing && credentialScope.importRevision === importRevision;
    void window.desktop.credential({ operation: "legacy-import-status" }).then((result) => {
      if (isCurrent() && !Array.isArray(result) && "legacyImport" in result)
        setLegacyImportAvailable(result.legacyImport === "available");
    }).catch(() => undefined);
    void window.desktop.credential({ operation: "list" }).then((result) => {
      if (!isCurrent()) return;
      const statuses = applyCredentialStatuses(result, credentialScope, generations);
      if (statuses.some((item) => item.status === "unavailable"))
        setError("Some saved provider connections could not be read.");
      setStatus("ready");
    }).catch(() => {
      if (!isCurrent()) return;
      if (credentialScope.credentialGeneration.size === generations.size)
        setError("Saved provider connections could not be loaded.");
      setStatus("ready");
    });
    return () => { observing = false; };
  }, [applyCredentialStatuses, credentialScope]);

  useLayoutEffect(() => {
    setSelection(null);
    setPreferences(null);
    setModels({});
    setManageModels({});
    setLoading({});
    setManageLoading({});
    setModelError(null);
    setVisibilityBusy(false);
    setVisibilityError(undefined);
    setVisibilitySaveError(undefined);
    if (!credentialScope) return;
    const scope: Scope = { client, credentials: credentialScope, grant: null, inventoryGeneration: new Map(), modelReads: new Map(), preferences: null, visibilityQueue: Promise.resolve(), visibilityPending: 0 };
    active.current = scope;
    const capturedGenerations = new Map(credentialScope.credentialGeneration);
    const loadRuntimeSettings = async (client: AppServerClient) => {
      const [selected, grant] = await Promise.allSettled([
        client.getProviderSelection(), client.getWorkspaceGrant(),
      ]);
      if (active.current !== scope) return;
      if (selected.status === "fulfilled") {
        const providerId = selected.value?.providerId;
        if (!providerId || credentialScope.credentialGeneration.get(providerId) === capturedGenerations.get(providerId))
          setSelection((current) => current ?? selected.value);
      }
      scope.grant =
        grant.status === "fulfilled" && grant.value?.readiness === "ready"
          ? { workspaceId: grant.value.workspaceId, grantedAt: grant.value.grantedAt }
          : null;
      if (scope.grant) {
        try {
          const grant = await currentPreferenceScope(scope, (expected) => {
            if (active.current !== expected) throw new Error("Provider settings scope changed.");
          });
          const value = await client.readProviderPreferences(undefined, grant);
          if (active.current !== scope) return;
          scope.preferences = value;
          setPreferences(value);
        } catch {
          if (active.current !== scope) return;
          setVisibilityError(
            "Workspace model visibility could not be loaded. Close settings and restore workspace access before retrying.",
          );
        }
      } else
        setVisibilityError(
          "Choose a project folder and restore access to save that project's model visibility.",
        );
    };
    if (client) void loadRuntimeSettings(client);
    else setVisibilityError("Start the Local runtime and open a project to save model visibility.");
    return () => {
      if (active.current === scope) active.current = null;
    };
  }, [client, credentialScope]);

  const requireScope = useCallback((): Scope => {
    const scope = active.current;
    if (!scope || scope.client !== client || scope.credentials !== credentialScope)
      throw new Error("Provider settings scope changed.");
    return scope;
  }, [client, credentialScope]);
  const assertCurrent = useCallback((scope: Scope) => {
    if (active.current !== scope)
      throw new Error("Provider settings scope changed.");
  }, []);
  const currentCredentialScope = useCallback((scope: Scope, providerId: string, generation: number) => {
    const current = active.current;
    if (!current || current.credentials !== scope.credentials ||
      current.credentials.credentialGeneration.get(providerId) !== generation) return null;
    return current;
  }, []);

  const importExistingKeys = useCallback(async () => {
    const owner = active.current?.credentials;
    if (!legacyImportAvailable || !owner || owner !== credentialScope || owner.importing) return;
    owner.importing = true;
    const isCurrent = () => active.current?.credentials === owner;
    setImporting(true);
    setImportNotice(null);
    try {
      const result = await window.desktop.credential({ operation: "import-legacy" });
      if (Array.isArray(result) || !("legacyImport" in result) ||
          result.legacyImport === "failed" || result.legacyImport === "available")
        throw new Error("Legacy credentials could not be imported");
      if (result.legacyImport === "not_available") {
        if (isCurrent()) {
          setLegacyImportAvailable(false);
          setImportNotice({ message: "There are no existing keys to import.", failed: false });
        }
        return;
      }
      if (!("count" in result)) throw new Error("Legacy credential import was not confirmed");
      const { count, remaining } = result;
      if (count > 0) onCredentialsChanged();
      if (!isCurrent()) return;
      setLegacyImportAvailable(remaining > 0);
      const imported = count === 1 ? "Imported 1 provider key." : `Imported ${count} provider keys.`;
      const incomplete =
        `${remaining} provider ${remaining === 1 ? "key" : "keys"} could not be imported.`;
      setImportNotice({
        message: remaining > 0
          ? `${count > 0 ? imported + " " : ""}${incomplete} ${legacyKeyRecovery}`
          : count > 0 ? imported : "No keys needed importing.",
        failed: remaining > 0,
      });
      if (count === 0) return;

      owner.importRevision += 1;
      setModels({});
      setManageModels({});
      setLoading({});
      setManageLoading({});
      setModelError(null);
      const generations = new Map(owner.credentialGeneration);
      try {
        const statuses = await window.desktop.credential({ operation: "list" });
        if (!isCurrent()) return;
        applyCredentialStatuses(statuses, owner, generations);
        setError(null);
      } catch {
        if (isCurrent()) setError("Keys were imported. Reopen provider settings to refresh the list.");
      } finally {
        if (isCurrent()) setStatus("ready");
      }
    } catch {
      if (isCurrent()) setImportNotice({
        message: `Could not import keys. Check access to the previous key store. ${legacyKeyRecovery}`,
        failed: true,
      });
    } finally {
      owner.importing = false;
      if (isCurrent()) setImporting(false);
    }
  }, [applyCredentialStatuses, credentialScope, legacyImportAvailable, onCredentialsChanged]);

  const loadInventory = useCallback(
    (providerId: string, surface: "picker" | "manage", limit = 150): Promise<ProviderSettingsModel[]> => {
      const scope = requireScope();
      const client = requireRuntime(scope);
      providerId = ProviderIdSchema.parse(providerId);
      const { credentialGeneration } = scope.credentials;
      const generation = credentialGeneration.get(providerId) ?? 0;
      const importRevision = scope.credentials.importRevision;
      const inventoryGeneration = scope.inventoryGeneration.get(providerId) ?? 0;
      const key = `${providerId}:${generation}:${importRevision}:${inventoryGeneration}:${surface}:${limit}`;
      const pending = scope.modelReads.get(key);
      if (pending) return pending;
      const setBusy = surface === "manage" ? setManageLoading : setLoading;
      setBusy((current) => ({ ...current, [providerId]: true }));
      const isReadCurrent = () => active.current === scope &&
        scope.credentials.importRevision === importRevision &&
        (credentialGeneration.get(providerId) ?? 0) === generation &&
        (scope.inventoryGeneration.get(providerId) ?? 0) === inventoryGeneration;
      const assertReadCurrent = () => {
        assertCurrent(scope);
        if (!isReadCurrent()) throw new Error("Provider credential changed during model discovery.");
      };
      const loadPage = async (query: Parameters<AppServerClient["getProviderModels"]>[2]) => {
        assertReadCurrent();
        const page = await client.getProviderModels(providerId, undefined, query);
        assertReadCurrent();
        assertProviderModelDiscoveryAvailable(page);
        return page;
      };
      const request = (async () => {
        const response = surface === "manage"
          ? await loadManageProviderModelInventory({ providerId, limit, loadPage })
          : shouldLoadCompletePickerInventory({ providerId, view: "all", surface, append: false })
            ? await loadCompletePickerInventory({ providerId, loadPage })
            : await loadPage({ view: "popular", surface: "picker", limit: 50 });
        assertReadCurrent();
        if (surface === "manage") setManageModels((current) => ({ ...current, [providerId]: response.models }));
        else setModels((current) => ({ ...current, [providerId]: response.models }));
        setModelError(null);
        return response.models;
      })().catch((error: unknown) => {
        if (isReadCurrent()) setModelError(error instanceof ProviderClientOperationError
          ? error.message : "Provider models could not be loaded. Retry model discovery.");
        throw error;
      }).finally(() => {
        if (scope.modelReads.get(key) === request) scope.modelReads.delete(key);
        if (isReadCurrent())
          setBusy((current) => ({ ...current, [providerId]: false }));
      });
      scope.modelReads.set(key, request);
      return request;
    },
    [requireScope, assertCurrent],
  );
  const loadModels = useCallback(async (providerId: string) => loadInventory(providerId, "picker"), [loadInventory]);
  const loadManageModels = useCallback(async (providerId: string, limit = 150) => loadInventory(providerId, "manage", limit), [loadInventory]);

  const connectCredential = useCallback(
    async (request: {
      providerId: string;
      secret: string;
      label?: string;
      config?: ProviderConnectionConfig;
    }) => {
      const scope = requireScope();
      const providerId = ProviderIdSchema.parse(request.providerId);
      if (!localProviderCatalog.some((entry) => entry.providerId === providerId))
        throw new Error("This provider is not available.");
      const { credentialGeneration } = scope.credentials;
      const generation = (credentialGeneration.get(providerId) ?? 0) + 1;
      credentialGeneration.set(providerId, generation);
      setLoading((current) => ({ ...current, [providerId]: false }));
      setManageLoading((current) => ({ ...current, [providerId]: false }));
      const assertCredentialCurrent = () => {
        const current = currentCredentialScope(scope, providerId, generation);
        if (!current) throw new Error("Provider credential changed.");
        return current;
      };
      const invalidateInventory = (current: Scope) => {
        current.inventoryGeneration.set(providerId, (current.inventoryGeneration.get(providerId) ?? 0) + 1);
        setModels((current) => {
          const next = { ...current }; delete next[providerId]; return next;
        });
        setManageModels((current) => {
          const next = { ...current }; delete next[providerId]; return next;
        });
        setLoading((current) => ({ ...current, [providerId]: false }));
        setManageLoading((current) => ({ ...current, [providerId]: false }));
      };
      let saved = false;
      let confirmedStatus: DesktopCredentialStatus | null = null;
      try {
        await window.desktop.credential({
          operation: "save",
          request: {
            providerId,
            apiKey: request.secret,
            ...(request.config ? { config: request.config } : {}),
          },
        });
        saved = true;
        assertCredentialCurrent();
        const receipt = await window.desktop.credential({
          operation: "status",
          providerId,
        });
        const current = assertCredentialCurrent();
        if (
          Array.isArray(receipt) ||
          !("status" in receipt) ||
          receipt.providerId !== providerId ||
          receipt.status !== "present"
        )
          throw new Error(
            "Protected credential storage did not confirm the save.",
          );
        confirmedStatus = receipt;
        setCredentials((current) => [
          ...current.filter((item) => item.providerId !== providerId),
          { providerId, status: receipt.status },
        ]);
        invalidateInventory(current);
        if (current !== scope) {
          setError("Credential saved in protected storage. Choose its model when the Local runtime is ready.");
          return;
        }
        const client = requireRuntime(scope);
        await client.refreshProviderModels(providerId);
        assertCredentialCurrent();
        assertCurrent(scope);
        // Invalidate in-flight catalog deliveries from before this refresh;
        // the protected credential generation remains unchanged.
        invalidateInventory(scope);
        const discovered = await loadModels(providerId);
        assertCredentialCurrent();
        assertCurrent(scope);
        const first = discovered.find(
          (model) => model.availability === undefined || model.availability === "available",
        );
        if (first) {
          const selected = await client.selectProvider(
            providerId,
            first.id,
          );
          assertCredentialCurrent();
          assertCurrent(scope);
          setSelection(selected);
        } else throw new Error("No available provider model was discovered.");
        setError(null);
        setModelError(null);
      } catch {
        const current = currentCredentialScope(scope, providerId, generation);
        if (confirmedStatus && current) {
          setModelError(null);
          setError(current.client
            ? "Credential saved in protected storage. Model discovery or selection is unavailable; retry discovery or choose an available model in Manage models."
            : "Credential saved in protected storage. Start the Local runtime to discover and select its models.");
          return;
        }
        throw new Error(
          saved
            ? "Credential saved in protected storage, but model selection could not be completed. Retry model selection."
            : "Provider credential could not be saved. Check access to your Desktop profile and retry.",
        );
      }
    },
    [requireScope, assertCurrent, currentCredentialScope, loadModels],
  );

  const disconnectCredential = useCallback(
    async (credential: ProviderSettingsCredential) => {
      const scope = requireScope();
      const providerId = ProviderIdSchema.parse(credential.providerId);
      const { credentialGeneration } = scope.credentials;
      const generation = (credentialGeneration.get(providerId) ?? 0) + 1;
      credentialGeneration.set(providerId, generation);
      setLoading((current) => ({ ...current, [providerId]: false }));
      setManageLoading((current) => ({ ...current, [providerId]: false }));
      try {
        await window.desktop.credential({ operation: "delete", providerId });
        const current = currentCredentialScope(scope, providerId, generation);
        if (!current) return;
        current.inventoryGeneration.set(providerId, (current.inventoryGeneration.get(providerId) ?? 0) + 1);
        setCredentials((current) =>
          current.filter((item) => item.providerId !== providerId),
        );
        setModels((current) => {
          const next = { ...current };
          delete next[providerId];
          return next;
        });
        setManageModels((current) => {
          const next = { ...current }; delete next[providerId]; return next;
        });
        setLoading((current) => ({ ...current, [providerId]: false }));
        setManageLoading((current) => ({ ...current, [providerId]: false }));
        if (current === scope && scope.client && selection?.providerId === providerId) {
          await scope.client.clearProviderSelection();
          if (active.current === scope && currentCredentialScope(scope, providerId, generation))
            setSelection(null);
        }
        if (currentCredentialScope(scope, providerId, generation)) setError(null);
      } catch {
        if (currentCredentialScope(scope, providerId, generation))
          setError("Provider credential could not be disconnected.");
        throw new Error("Provider credential could not be disconnected.");
      }
    },
    [requireScope, currentCredentialScope, selection],
  );

  const applySessionSelection = useCallback(
    async (request: { providerId: string; modelId?: string }) => {
      const scope = requireScope();
      if (!request.modelId)
        throw new Error("Choose an available provider model.");
      const selected = await requireRuntime(scope).selectProvider(
        request.providerId,
        request.modelId,
      );
      assertCurrent(scope);
      setSelection(selected);
      return selected;
    },
    [requireScope, assertCurrent],
  );

  const queueVisibility = useCallback(
    (providerId: string, change: (current: BYOKPreference) => string[]) => {
      const scope = requireScope();
      if (!scope.grant || !scope.preferences) return;
      // Admit synchronously, before React can render the busy state. Every admitted
      // edit reads the project owner again, never a stale React render.
      if (scope.visibilityPending === 0) setVisibilitySaveError(undefined);
      scope.visibilityPending += 1;
      setVisibilityBusy(true);
      scope.visibilityQueue = scope.visibilityQueue.then(async () => {
        assertCurrent(scope);
        const grant = await currentPreferenceScope(scope, assertCurrent);
        assertCurrent(scope);
        const current = await requireRuntime(scope).readProviderPreferences(undefined, grant);
        assertCurrent(scope);
        const visibleModelIds = { ...current.visibleModelIds, [providerId]: change(current) };
        const value = await requireRuntime(scope).updateProviderPreferences(undefined, { visibleModelIds }, grant);
        assertCurrent(scope);
        scope.preferences = value;
        setPreferences(value);
      }).catch(() => {
        if (active.current === scope)
          setVisibilitySaveError("Could not confirm model visibility. Try again or reopen the project if access changed.");
      }).finally(() => {
        scope.visibilityPending -= 1;
        if (active.current === scope) setVisibilityBusy(scope.visibilityPending > 0);
      });
    },
    [requireScope, assertCurrent],
  );
  const saveVisibility = useCallback(
    (providerId: string, modelIds: string[]) => {
      const captured = [...modelIds];
      queueVisibility(providerId, () => captured);
    },
    [queueVisibility],
  );
  const toggleModelVisibility = useCallback(
    (providerId: string, modelId: string) => {
      const discovered = (manageModels[providerId] ?? models[providerId] ?? []).map((model) => model.id);
      const displayed = preferences?.visibleModelIds[providerId];
      const desiredVisible = !(displayed?.includes(modelId) ?? true);
      queueVisibility(providerId, (currentPreferences) => {
        const current = new Set(currentPreferences.visibleModelIds[providerId] ?? discovered);
        // Retry the displayed intent even if the previous save committed without a response.
        if (desiredVisible) current.add(modelId);
        else current.delete(modelId);
        return [...current];
      });
    },
    [preferences, manageModels, models, queueVisibility],
  );

  const visibleModelIds = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(preferences?.visibleModelIds ?? {}).map(
          ([providerId, ids]) => [providerId, new Set(ids)],
        ),
      ),
    [preferences],
  );

  const pickerModels = useMemo(() => Object.fromEntries(
    [...new Set([...Object.keys(models), ...Object.keys(manageModels)])].map((providerId) => [
      providerId,
      includeManagedPickerModels(models[providerId] ?? [], manageModels[providerId] ?? [], visibleModelIds[providerId],
        selection?.providerId === providerId ? selection.modelId : undefined),
    ]),
  ), [models, manageModels, visibleModelIds, selection]);

  return {
    status: error || modelError ? "error" : status,
    error: modelError ?? error,
    catalog: localProviderCatalog,
    credentials,
    legacyCredentialImport: legacyImportAvailable || importNotice
      ? { available: legacyImportAvailable, pending: importing, notice: importNotice, importExisting: importExistingKeys }
      : undefined,
    providerModels: pickerModels,
    manageProviderModels: manageModels,
    visibleModelIds,
    loadingModelsForProviderId:
      Object.keys(loading).find((providerId) => loading[providerId]) ?? null,
    loadingManageModelsForProviderIds: manageLoading,
    preferences,
    selectedProviderId: selection?.providerId ?? null,
    selectedCredentialId: null,
    selectedModelId: selection?.modelId ?? null,
    connectCredential,
    disconnectCredential,
    applySessionSelection,
    loadProviderModels: loadModels,
    loadManageProviderModels: loadManageModels,
    validateCredential: async () => {
      throw new Error(unsupportedValidation);
    },
    toggleModelVisibility,
    setProviderVisibleModels: saveVisibility,
    visibilitySaveError,
    visibilityUnavailableReason: visibilityBusy
      ? "Saving model visibility…"
      : visibilityError ?? (client && !preferences ? "Loading model visibility…" : undefined),
    credentialValidationUnavailableReason: unsupportedValidation,
  };
}
