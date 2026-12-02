import {
  ConnectProviderChooser,
} from "@legioncode/client-ui";
import {
  getLaunchSupportedProviders,
  ProviderIdSchema,
  type ProviderConnectionConfig,
  type ProviderId,
  type ProviderRegistryEntry,
} from "@repo/shared-types";
import { useEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk/platform/app-server-client";

import type { DesktopCredentialStatus } from "../../shared/desktop-api";

type Selection = { providerId: ProviderId; modelId: string };
type ModelOption = { id: string; name: string; deprecated?: boolean; availability?: string };

type Props = { client: AppServerClient | null; ready: boolean };

export function DesktopProviderSetup({ client, ready }: Props): React.JSX.Element {
  const [catalog, setCatalog] = useState<ProviderRegistryEntry[]>([]);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [selectedCredentialStatus, setSelectedCredentialStatus] = useState<DesktopCredentialStatus["status"] | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [credentials, setCredentials] = useState<DesktopCredentialStatus[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [credentialRevision, setCredentialRevision] = useState(0);
  const [legacyImportAvailable, setLegacyImportAvailable] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<{ message: string; failed: boolean } | null>(null);
  const importPending = useRef(false);

  useEffect(() => {
    let active = true;
    void window.desktop.credential({ operation: "legacy-import-status" }).then((result) => {
      if (active && !Array.isArray(result) && "legacyImport" in result) {
        setLegacyImportAvailable(result.legacyImport === "available");
      }
    }).catch(() => { /* Import is unavailable. Provider setup remains usable. */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!client || !ready) return;
    let active = true;
    setLoadError(null);
    void Promise.all([client.getProviderCatalog(), client.getProviderSelection()])
      .then(async ([entries, selection]) => {
        const supported = getLaunchSupportedProviders(entries)
          .filter((entry) => entry.authModes.includes("api_key"));
        const statuses = await Promise.all(
          supported.map((provider) => window.desktop.credential({
            operation: "status",
            providerId: ProviderIdSchema.parse(provider.providerId),
          })),
        );
        if (!active) return;
        setCatalog(supported);
        setCredentials(statuses.filter((item): item is DesktopCredentialStatus =>
          !Array.isArray(item) && "status" in item,
        ));
        setSelected(selection);
        if (selection) {
          const credentialStatus = await window.desktop.credential({
            operation: "status",
            providerId: selection.providerId,
          });
          if (!active) return;
          if (!Array.isArray(credentialStatus) && "status" in credentialStatus) {
            setSelectedCredentialStatus(credentialStatus.status);
          }
          if (!Array.isArray(credentialStatus) && "status" in credentialStatus && credentialStatus.status === "present") {
            const discovered = await client.getProviderModels(selection.providerId);
            if (!active) return;
            setModels(toOptions(discovered.models));
          }
        }
      })
      .catch(() => {
        if (active) setLoadError("Provider catalog or selection could not be loaded.");
      });
    return () => { active = false; };
  }, [client, ready, credentialRevision]);

  async function importExistingKeys(): Promise<void> {
    if (importPending.current || connecting) return;
    importPending.current = true;
    setImporting(true);
    setImportNotice(null);
    try {
      const result = await window.desktop.credential({ operation: "import-legacy" });
      if (!Array.isArray(result) && "legacyImport" in result) {
        if (result.legacyImport === "imported") {
          setLegacyImportAvailable(false);
          setCredentialRevision((value) => value + 1);
          setImportNotice({
            message: result.count ? `Imported ${result.count} provider ${result.count === 1 ? "key" : "keys"}.` : "No keys needed importing.",
            failed: false,
          });
          return;
        }
        if (result.legacyImport === "not_available") {
          setLegacyImportAvailable(false);
          setImportNotice({ message: "There are no existing keys to import.", failed: false });
          return;
        }
      }
      throw new Error("Import failed");
    } catch {
      setImportNotice({ message: "Could not import keys. Check access to the previous key store and try again.", failed: true });
    } finally {
      importPending.current = false;
      setImporting(false);
    }
  }

  async function refreshStatus(providerId: ProviderId): Promise<void> {
    const result = await window.desktop.credential({ operation: "status", providerId });
    if (!Array.isArray(result) && "status" in result) {
      setCredentials((current) => [
        ...current.filter((item) => item.providerId !== providerId),
        result,
      ]);
      if (selected?.providerId === providerId) setSelectedCredentialStatus(result.status);
    }
  }

  async function activateProvider(appServer: AppServerClient, providerId: ProviderId): Promise<boolean> {
    const discovered = await appServer.getProviderModels(providerId);
    const availableModels = toOptions(discovered.models);
    const firstModel = availableModels[0];
    if (!firstModel) return false;
    const selection = await appServer.selectProvider(providerId, firstModel.id);
    setSelected(selection);
    setSelectedCredentialStatus("present");
    setModels(availableModels);
    return true;
  }

  async function useSavedProvider(providerId: ProviderId): Promise<void> {
    if (!client || !ready || connecting || importing) return;
    setConnecting(true);
    setConnectError(null);
    setSuccess(null);
    try {
      if (await activateProvider(client, providerId)) {
        setSuccess("Provider model selection saved.");
      } else setConnectError("No models are available for this provider.");
    } catch {
      setConnectError("Could not load models for this provider. Try again.");
    } finally {
      setConnecting(false);
    }
  }

  async function connect(providerIdRaw: string, secret: string, _label?: string, config?: ProviderConnectionConfig): Promise<void> {
    const providerId = ProviderIdSchema.parse(providerIdRaw);
    if (!catalog.some((entry) => entry.providerId === providerId)) {
      throw new Error("This provider is not available in the current catalog.");
    }
    setConnecting(true);
    setConnectError(null);
    setSuccess(null);
    let credentialSaved = false;
    try {
      await window.desktop.credential({
        operation: "save",
        request: { providerId, apiKey: secret, ...(config ? { config } : {}) },
      });
      credentialSaved = true;
      await refreshStatus(providerId);
      if (!client) throw new Error("Provider selection is not ready.");
      if (!(await activateProvider(client, providerId))) {
        setSuccess("Credential saved. No registry-declared models are available for this provider yet.");
        return;
      }
      setSuccess("Provider credential saved and route selected.");
    } catch {
      setConnectError(credentialSaved
        ? "Credential saved on this device. Retry model selection to finish connecting."
        : "Provider credential could not be saved. Check access to your Desktop profile and retry.");
      throw new Error("Provider setup could not be completed");
    } finally {
      setConnecting(false);
    }
  }

  async function chooseModel(modelId: string): Promise<void> {
    if (!client || !selected) return;
    setConnectError(null);
    try {
      const next = await client.selectProvider(selected.providerId, modelId);
      setSelected(next);
      setSuccess("Provider model selection saved.");
    } catch {
      setConnectError("Provider model selection could not be saved.");
    }
  }

  async function removeCredential(providerId: ProviderId): Promise<void> {
    if (!client) return;
    try {
      await window.desktop.credential({ operation: "delete", providerId });
      await refreshStatus(providerId);
      if (selected?.providerId === providerId) {
        await client.clearProviderSelection();
        setSelected(null);
        setSelectedCredentialStatus(null);
        setModels([]);
      }
      setSuccess("Provider credential deleted.");
    } catch {
      setConnectError("Provider credential could not be deleted.");
    }
  }

  return (
    <section className="desktop-provider-setup" aria-labelledby="provider-heading">
      <p className="eyebrow">Inference provider</p>
      <h2 id="provider-heading">Provider setup</h2>
      {loadError ? <p role="alert">{loadError}</p> : null}
      {legacyImportAvailable ? (
        <button type="button" disabled={importing || connecting} onClick={() => void importExistingKeys()}>
          {importing ? "Importing keys…" : "Import existing keys"}
        </button>
      ) : null}
      {importNotice ? <p role={importNotice.failed ? "alert" : "status"}>{importNotice.message}</p> : null}
      {selected ? (
        <div className="desktop-provider-selection" aria-label="Selected provider route">
          <p>
            {selectedCredentialStatus === "present" ? "Selected route" : "Stored route metadata"}: {catalog.find((item) => item.providerId === selected.providerId)?.displayName ?? selected.providerId}
            {" / "}{selected.modelId}
          </p>
          {selectedCredentialStatus && selectedCredentialStatus !== "present" ? (
            <p role="status">Credential: {selectedCredentialStatus === "missing" ? "Missing" : "Unavailable"}. Save a protected credential before using this route.</p>
          ) : null}
          {models.length > 0 ? (
            <label>
              Model
              <select value={selected.modelId} disabled={connecting || importing} onChange={(event) => void chooseModel(event.currentTarget.value)}>
                {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
              </select>
            </label>
          ) : <p role="status">No registry-declared models are available for this provider yet.</p>}
        </div>
      ) : <p>No provider route selected.</p>}
      <div className="desktop-provider-credentials" aria-label="Saved provider credentials">
        {credentials.map((credential) => (
          <div key={credential.providerId}>
            <span>{catalog.find((item) => item.providerId === credential.providerId)?.displayName ?? credential.providerId}: {credential.status === "present" ? "Saved" : credential.status === "missing" ? "Missing" : "Unavailable"}</span>
            {credential.status === "present" ? (
              <>
                {credential.providerId !== selected?.providerId ? (
                  <button type="button" disabled={!ready || connecting || importing} onClick={() => void useSavedProvider(credential.providerId)}>
                    Use provider
                  </button>
                ) : null}
                <button type="button" disabled={connecting || importing} onClick={() => void removeCredential(credential.providerId)}>
                  Delete key
                </button>
              </>
            ) : null}
          </div>
        ))}
      </div>
      {catalog.length > 0 ? (
        <ConnectProviderChooser
          catalog={catalog}
          onConnect={connect}
          credentialStorage="device"
          isConnecting={connecting || importing}
          error={connectError}
          errorRecovery={connectError ? {
            message: connectError,
            remediation: "Check that LegionCode can access your Desktop profile, then retry provider setup.",
          } : null}
          success={success}
          onErrorClear={() => setConnectError(null)}
          presentation="plain"
          showTitle={false}
        />
      ) : null}
    </section>
  );
}

function toOptions(models: readonly ModelOption[]): ModelOption[] {
  return models.filter((model) => !model.deprecated && model.availability !== "unsupported_transport");
}
