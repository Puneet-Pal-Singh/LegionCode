import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  loadCompletePickerInventory,
  assertProviderModelDiscoveryAvailable,
  ProviderClientOperationError,
  loadManageProviderModelInventory,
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
};
type ModelVisibility = Record<string, string[]>;
type VisibilityEdit = (current: ModelVisibility) => string[];
function applyVisibilityEdits(base: ModelVisibility, providerId: string, edits: VisibilityEdit[]) {
  const draft = { ...base };
  for (const edit of edits) draft[providerId] = edit(draft);
  return draft[providerId]!;
}

type Scope = {
  client: AppServerClient | null;
  credentials: CredentialScope;
  grant: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt"> | null;
  inventoryGeneration: Map<string, number>;
  modelReads: Map<string, Promise<ProviderSettingsModel[]>>;
  visibility: ModelVisibility | null;
  visibilityEdits: Map<string, VisibilityEdit[]>;
};
type Selection = Awaited<ReturnType<AppServerClient["getProviderSelection"]>>;
const unsupportedValidation =
  "Protected credentials can be replaced or disconnected here; saved keys are never read into this UI.";
const localProviderCatalog = getLaunchSupportedProviders().filter((provider) =>
  provider.authModes.includes("api_key"),
);

function requireRuntime(scope: Scope): AppServerClient {
  if (!scope.client) throw new Error("Local model setup requires a running Desktop runtime.");
  return scope.client;
}

async function currentPreferenceScope(scope: Scope, assertCurrent: (scope: Scope) => void) {
  const grant = await requireRuntime(scope).getWorkspaceGrant();
  assertCurrent(scope);
  const expected = scope.grant;
  if (grant?.readiness !== "ready" && !expected) return undefined;
  if (grant?.readiness === "ready" && expected && grant.workspaceId === expected.workspaceId && grant.grantedAt === expected.grantedAt)
    return expected;
  throw new Error("Workspace access changed. Reopen settings before changing model visibility.");
}

/** Metadata projection and commands only; saved credential values stay in main. */
export function useDesktopProviderSettings(
  client: AppServerClient | null,
  enabled: boolean,
): ProviderSettingsPort & { visibilityBusy: boolean; saveAgentKey(providerId: string, secret: string): Promise<void> } {
  const active = useRef<Scope | null>(null);
  // Main owns the vault even when the Local runtime starts or restarts.
  const credentialScope = useMemo<CredentialScope | null>(() =>
    enabled ? { credentialGeneration: new Map() } : null, [enabled]);
  const [credentials, setCredentials] = useState<ProviderSettingsCredential[]>(
    [],
  );
  const [selection, setSelection] = useState<Selection>(null);
  const [preferences, setPreferences] = useState<BYOKPreference | null>(null);
  const [visibility, setVisibility] = useState<ModelVisibility | null>(null);
  const [models, setModels] = useState<Record<string, ProviderSettingsModel[]>>(
    {},
  );
  const [manageModels, setManageModels] = useState<Record<string, ProviderSettingsModel[]>>({});
  const [manageLoading, setManageLoading] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<ProviderSettingsPort["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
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
    setError(null);
    if (!credentialScope) {
      setStatus("idle");
      return;
    }
    let observing = true;
    setStatus("loading");
    const generations = new Map(credentialScope.credentialGeneration);
    void window.desktop.credential({ operation: "list" }).then((result) => {
      if (!observing) return;
      const statuses = applyCredentialStatuses(result, credentialScope, generations);
      if (statuses.some((item) => item.status === "unavailable"))
        setError("Some saved provider connections could not be read.");
      setStatus("ready");
    }).catch(() => {
      if (!observing) return;
      if (credentialScope.credentialGeneration.size === generations.size)
        setError("Saved provider connections could not be loaded.");
      setStatus("ready");
    });
    return () => { observing = false; };
  }, [applyCredentialStatuses, credentialScope]);

  useLayoutEffect(() => {
    setSelection(null);
    setPreferences(null);
    setVisibility(null);
    setModels({});
    setManageModels({});
    setLoading({});
    setManageLoading({});
    setModelError(null);
    setVisibilityBusy(false);
    setVisibilityError(undefined);
    setVisibilitySaveError(undefined);
    if (!credentialScope) return;
    const scope: Scope = { client, credentials: credentialScope, grant: null, inventoryGeneration: new Map(), modelReads: new Map(), visibility: null, visibilityEdits: new Map() };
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
      if (grant.status === "rejected") {
        setVisibilityError("Model visibility could not be loaded. Reopen settings to try again.");
        return;
      }
      const workspace = grant.value;
      scope.grant = workspace?.readiness === "ready"
        ? { workspaceId: workspace.workspaceId, grantedAt: workspace.grantedAt }
        : null;
      try {
        const current = await currentPreferenceScope(scope, (expected) => {
          if (active.current !== expected) throw new Error("Provider settings scope changed.");
        });
        const value = await client.getLocalModelVisibility(current);
        if (active.current !== scope) return;
        scope.visibility = value;
        setVisibility(value);
        if (current) {
          const projectPreferences = await client.readProviderPreferences(undefined, current).catch(() => null);
          if (active.current === scope) setPreferences(projectPreferences);
        }
      } catch {
        if (active.current === scope)
          setVisibilityError("Model visibility could not be loaded. Reopen settings to try again.");
      }
    };
    if (client) void loadRuntimeSettings(client);
    else setVisibilityError("Start the Local runtime to change model visibility.");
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

  const loadInventory = useCallback(
    (providerId: string, surface: "picker" | "manage", limit = 150): Promise<ProviderSettingsModel[]> => {
      const scope = requireScope();
      const client = requireRuntime(scope);
      providerId = ProviderIdSchema.parse(providerId);
      const { credentialGeneration } = scope.credentials;
      const generation = credentialGeneration.get(providerId) ?? 0;
      const inventoryGeneration = scope.inventoryGeneration.get(providerId) ?? 0;
      const key = `${providerId}:${generation}:${inventoryGeneration}:${surface}:${limit}`;
      const pending = scope.modelReads.get(key);
      if (pending) return pending;
      const setBusy = surface === "manage" ? setManageLoading : setLoading;
      setBusy((current) => ({ ...current, [providerId]: true }));
      const isReadCurrent = () => active.current === scope &&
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
          : await loadCompletePickerInventory({ providerId, limit: 200, loadPage });
        assertReadCurrent();
        if (surface === "manage") setManageModels((current) => ({ ...current, [providerId]: response.models }));
        else setModels((current) => ({
          ...current,
          [providerId]: response.models,
        }));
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
      saveOnly?: boolean;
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
        if (request.saveOnly) return;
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
        // Reconnecting a key must not replace a saved route with the first
        // discovery result, even if the saved model is temporarily unavailable.
        const savedSelection = await client.getProviderSelection();
        assertCredentialCurrent();
        assertCurrent(scope);
        if (savedSelection) {
          setSelection(savedSelection);
          setError(null);
          setModelError(null);
          return;
        }
        const available = discovered.filter(
          (model) => model.availability === undefined || model.availability === "available",
        );
        if (!available.length) throw new Error("No available provider model was discovered.");
        const grant = await currentPreferenceScope(scope, assertCurrent);
        const savedVisibility = await client.getLocalModelVisibility(grant);
        assertCredentialCurrent();
        assertCurrent(scope);
        const visible = scope.visibilityEdits.has(providerId) ? scope.visibility?.[providerId] : savedVisibility[providerId];
        const first = available.find(model => !visible || visible.includes(model.id));
        if (first) {
          const selected = await client.selectProvider(
            providerId,
            first.id,
          );
          assertCredentialCurrent();
          assertCurrent(scope);
          setSelection(selected);
        } else setSelection(null);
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
            : "Provider credential could not be saved. Check protected OS storage and retry.",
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
    (providerId: string, change: VisibilityEdit) => {
      const scope = requireScope();
      if (!scope.visibility) return;
      const edits = scope.visibilityEdits;
      const saving = edits.size > 0;
      const pending = edits.get(providerId) ?? [];
      pending.push(change);
      edits.set(providerId, pending);
      const previous = scope.visibility;
      scope.visibility = { ...previous, [providerId]: change(previous) };
      setVisibility(scope.visibility);
      if (saving) return;

      setVisibilitySaveError(undefined);
      setVisibilityBusy(true);
      // Keep the in-flight edits in the map. Changes made during the write
      // are projected on top of its receipt, never replaced by that receipt.
      void (async () => {
        let confirmed = previous;
        while (edits.size && active.current === scope) {
          const [id, batch] = edits.entries().next().value!;
          let sent = batch.length;
          try {
            const runtime = requireRuntime(scope);
            const grant = await currentPreferenceScope(scope, assertCurrent);
            const fresh = await runtime.getLocalModelVisibility(grant);
            assertCurrent(scope);
            confirmed = fresh;
            await currentPreferenceScope(scope, assertCurrent);
            sent = batch.length;
            const desired = applyVisibilityEdits(fresh, id, batch);
            confirmed = await runtime.setLocalProviderVisibleModels(id, desired, grant);
            batch.splice(0, sent);
          } catch {
            if (active.current !== scope) return;
            // A newer edit can still save the full intended selection. Never
            // automatically replay a failed write without a new user action.
            if (batch.length === sent) {
              batch.length = 0;
              setVisibilitySaveError("Could not confirm model visibility. Try again or reopen settings if project access changed.");
            }
          }
          if (active.current !== scope) return;
          if (!batch.length) edits.delete(id);
          const projected = { ...confirmed };
          for (const [key, remaining] of edits)
            projected[key] = applyVisibilityEdits(confirmed, key, remaining);
          scope.visibility = projected;
          setVisibility(projected);
        }
        if (active.current === scope) setVisibilityBusy(false);
      })();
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
      const discovered = (manageModels[providerId] ?? models[providerId] ?? [])
        .filter((model) => (model.availability ?? "available") === "available")
        .map((model) => model.id);
      const displayed = requireScope().visibility?.[providerId];
      const desiredVisible = !(displayed?.includes(modelId) ?? true);
      queueVisibility(providerId, (currentVisibility) => {
        const current = new Set(currentVisibility[providerId] ?? discovered);
        // Retry the displayed intent even if the previous save committed without a response.
        if (desiredVisible) current.add(modelId);
        else current.delete(modelId);
        return [...current];
      });
    },
    [requireScope, manageModels, models, queueVisibility],
  );

  const visibleModelIds = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(visibility ?? {}).map(
          ([providerId, ids]) => [providerId, new Set(ids)],
        ),
      ),
    [visibility],
  );

  const pickerModels = useMemo(() => Object.fromEntries(
    [...new Set([...Object.keys(models), ...Object.keys(manageModels)])].map((providerId) => [
      providerId,
      includeManagedPickerModels(
        models[providerId] ?? [],
        (manageModels[providerId] ?? []).filter((model) => (model.availability ?? "available") === "available"),
        visibleModelIds[providerId],
        selection?.providerId === providerId ? selection.modelId : undefined,
      ),
    ]),
  ), [models, manageModels, visibleModelIds, selection]);

  return {
    status: error || modelError ? "error" : status,
    credentialStorage: "device",
    error: modelError ?? error,
    catalog: localProviderCatalog,
    credentials,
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
    saveAgentKey: (providerId: string, secret: string) => connectCredential({ providerId, secret, saveOnly: true }),
    disconnectCredential,
    applySessionSelection,
    loadProviderModels: loadModels,
    loadManageProviderModels: loadManageModels,
    validateCredential: async () => {
      throw new Error(unsupportedValidation);
    },
    toggleModelVisibility,
    setProviderVisibleModels: saveVisibility,
    visibilityBusy,
    visibilitySaveError,
    visibilityUnavailableReason: visibilityError ?? (client && !visibility ? "Loading model visibility…" : undefined),
    credentialValidationUnavailableReason: unsupportedValidation,
  };
}
