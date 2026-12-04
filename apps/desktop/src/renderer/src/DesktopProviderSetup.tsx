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
import { useEffect, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk/platform/app-server-client";

import type { DesktopCredentialMigration, DesktopCredentialStatus } from "../../shared/desktop-api";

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
  const [migration, setMigration] = useState<DesktopCredentialMigration | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState(false);
  const [credentialRefresh, setCredentialRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    void window.desktop.credential({ operation: "migration-status" }).then((result) => {
      if (active && !Array.isArray(result) && "migration" in result) {
        setMigration(result.migration);
        setRecoveryError(false);
      }
    }).catch(() => {
      if (active) setRecoveryError(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!client || !ready) return;
    let active = true;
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
        setLoadError(null);
        setCatalog(supported);
        setCredentials(statuses.filter((item): item is DesktopCredentialStatus =>
          !Array.isArray(item) && "status" in item,
        ));
        setSelected(selection);
        setSelectedCredentialStatus(null);
        setModels([]);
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
  }, [client, ready, credentialRefresh]);

  async function recoverMigration(operation: "import-legacy-vault" | "keep-legacy-vault"): Promise<void> {
    setRecovering(true);
    setRecoveryError(false);
    try {
      const result = await window.desktop.credential({ operation });
      if (!Array.isArray(result) && "migration" in result) setMigration(result.migration);
      setCredentialRefresh((current) => current + 1);
    } catch {
      setRecoveryError(true);
    } finally {
      setRecovering(false);
    }
  }

  async function refreshStatus(providerId: ProviderId): Promise<void> {
    const [result, migrationResult] = await Promise.all([
      window.desktop.credential({ operation: "status", providerId }),
      window.desktop.credential({ operation: "migration-status" }),
    ]);
    if (!Array.isArray(migrationResult) && "migration" in migrationResult) {
      setMigration(migrationResult.migration);
    }
    if (!Array.isArray(result) && "status" in result) {
      setCredentials((current) => [
        ...current.filter((item) => item.providerId !== providerId),
        result,
      ]);
      if (selected?.providerId === providerId) setSelectedCredentialStatus(result.status);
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
      const discovered = await client.getProviderModels(providerId);
      const availableModels = toOptions(discovered.models);
      if (availableModels.length === 0) {
        setSuccess("Credential saved. No registry-declared models are available for this provider yet.");
        return;
      }
      const nextSelection = await client.selectProvider(providerId, availableModels[0]!.id);
      setSelected(nextSelection);
      setSelectedCredentialStatus("present");
      setModels(availableModels);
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

  const awaitingApproval = migration === "awaiting-approval";
  const canChangeCredentials = !recovering && (migration === "ready" || migration === "needs-retry");

  return (
    <section className="desktop-provider-setup" aria-labelledby="provider-heading">
      <p className="eyebrow">Inference provider</p>
      <h2 id="provider-heading">Provider setup</h2>
      {loadError ? <p role="alert">{loadError}</p> : null}
      {migration && migration !== "ready" && (
        <div className="desktop-provider-selection" aria-label="Credential migration">
          {awaitingApproval ? (
            <>
              <h3>Import your saved provider keys</h3>
              <p>Importing moves your keys from the encrypted vault to an unencrypted SQLite database on this device. Your OS account controls file access.</p>
            </>
          ) : (
            <p role="status">
              {migration === "needs-retry"
                ? "Some saved keys could not be imported. Imported keys are available. Unlock your system credential store and retry, or re-enter the unavailable keys below."
                : "The old credential vault could not be read. Retry the import or keep the encrypted vault and enter fresh keys."}
            </p>
          )}
          <button type="button" disabled={recovering || connecting} onClick={() => void recoverMigration("import-legacy-vault")}>
            {awaitingApproval ? "Import saved keys" : "Retry import"}
          </button>
          <button type="button" disabled={recovering || connecting} onClick={() => void recoverMigration("keep-legacy-vault")}>
            {awaitingApproval ? "Keep old vault and enter new keys" : "Keep old vault and stop importing"}
          </button>
        </div>
      )}
      {recoveryError && <p role="alert">Credential migration could not finish. The old vault was preserved.</p>}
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
              <select value={selected.modelId} onChange={(event) => void chooseModel(event.currentTarget.value)}>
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
              <button type="button" disabled={!canChangeCredentials} onClick={() => void removeCredential(credential.providerId)}>
                Delete key
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {catalog.length > 0 && canChangeCredentials ? (
        <ConnectProviderChooser
          catalog={catalog}
          onConnect={connect}
          credentialStorage="device"
          isConnecting={connecting}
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
