import { ConnectProviderChooser, ProviderIcon } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import {
  ProviderIdSchema,
  type ProviderConnectionConfig,
  type ProviderId,
} from "@repo/shared-types";
import { useEffect, useId, useState } from "react";
import { DesktopCodexOnboarding } from "./DesktopCodexOnboarding";
import { loadDesktopProviderModels, useDesktopProviderSettings } from "./useDesktopProviderSettings";

type ProviderView =
  | { kind: "codex" }
  | { kind: "provider"; providerId: ProviderId }
  | { kind: "add"; replace?: ProviderId };

interface Props {
  client: AppServerClient | null;
  ready: boolean;
  codexArch?: string;
  preferApiProvider: boolean;
}

export function DesktopProviderSetup({ client, ready, codexArch, preferApiProvider }: Props) {
  const id = useId();
  const [view, setView] = useState<ProviderView | null>(null);
  const settings = useDesktopProviderSettings(client, ready);
  const { snapshot, busy, notice } = settings;
  const selection = snapshot?.selection;
  const activeView: ProviderView = view ?? (
    codexArch && !preferApiProvider ? { kind: "codex" }
      : selection ? { kind: "provider", providerId: selection.providerId }
      : { kind: "add" }
  );
  const providerIds = new Set(snapshot?.savedKeys);
  if (selection) providerIds.add(selection.providerId);
  if (activeView.kind === "provider") providerIds.add(activeView.providerId);
  const orderedProviders = [...providerIds].map((providerId) => ({
    providerId,
    label: snapshot?.catalog.find((entry) => entry.providerId === providerId)?.displayName ?? providerId,
  })).sort((left, right) => left.label.localeCompare(right.label));
  const provider = activeView.kind === "provider"
    ? orderedProviders.find((item) => item.providerId === activeView.providerId)
    : undefined;
  const replaceId = activeView.kind === "add" ? activeView.replace : undefined;
  const connectable = snapshot?.catalog.filter((entry) => replaceId
    ? entry.providerId === replaceId
    : !orderedProviders.some(({ providerId }) => providerId === entry.providerId)) ?? [];

  function navigate(next: ProviderView) {
    settings.clearNotice();
    setView(next);
  }

  async function connect(providerId: string, secret: string, _label?: string, config?: ProviderConnectionConfig) {
    const id = ProviderIdSchema.parse(providerId);
    await settings.saveKey(id, secret, config, () => {
      setView({ kind: "provider", providerId: id });
    });
  }

  return (
    <>
      <p className="desktop-provider-scope">Provider settings apply to this device.</p>
      <div className="desktop-provider-directory">
        <nav className="desktop-provider-list" aria-label="Providers">
          {codexArch && (
            <button
              type="button"
              aria-current={activeView.kind === "codex" ? "true" : undefined}
              aria-controls={id}
              disabled={busy}
              onClick={() => navigate({ kind: "codex" })}
            >
              <ProviderIcon providerId="openai" />
              <span><strong>Codex</strong><small>Local runtime</small></span>
            </button>
          )}
          {orderedProviders.map(({ providerId, label }) => (
            <button
              key={providerId}
              type="button"
              aria-current={provider?.providerId === providerId || replaceId === providerId ? "true" : undefined}
              aria-controls={id}
              disabled={busy}
              onClick={() => navigate({ kind: "provider", providerId })}
            >
              <ProviderIcon providerId={providerId} />
              <span>
                <strong>{label}</strong>
                <small>{snapshot?.savedKeys.has(providerId)
                  ? selection?.providerId === providerId ? "Selected for inference" : "API key saved"
                  : "No API key saved"}</small>
              </span>
            </button>
          ))}
          <button
            type="button"
            aria-current={activeView.kind === "add" && !replaceId ? "true" : undefined}
            aria-controls={id}
            disabled={busy}
            onClick={() => navigate({ kind: "add" })}
          >
            <span className="desktop-provider-add-icon" aria-hidden="true">+</span>
            <strong>Add API provider</strong>
          </button>
        </nav>
        <div id={id} className="desktop-provider-detail">
          {notice && <p className="desktop-provider-notice" role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>}
          {codexArch && (
            <div hidden={activeView.kind !== "codex"}>
              <DesktopCodexOnboarding arch={codexArch} />
            </div>
          )}
          {activeView.kind !== "codex" && !snapshot && (
            settings.error ? (
              <div className="desktop-provider-message">
                <p role="alert">{settings.error}</p>
                <button type="button" onClick={settings.retry}>Retry</button>
              </div>
            ) : (
              <p role="status">{ready ? "Loading API providers…" : "Waiting for the local environment…"}</p>
            )
          )}
          {activeView.kind === "add" && snapshot && (
            <>
              <h4>{replaceId ? "Replace API key" : "Add API provider"}</h4>
              {connectable.length > 0 ? (
                <ConnectProviderChooser
                  key={replaceId ?? "add"}
                  catalog={connectable}
                  initialSelectedProviderId={replaceId}
                  onConnect={connect}
                  credentialStorage="device"
                  isConnecting={busy}
                  onErrorClear={settings.clearNotice}
                  presentation="plain"
                  showTitle={false}
                />
              ) : (
                <p>{snapshot.catalog.length === 0 || replaceId
                  ? "No matching API providers are available."
                  : "All available API providers already have a key saved."}</p>
              )}
            </>
          )}
          {provider && snapshot && client && (
            <ApiProviderDetails
              key={provider.providerId}
              client={client}
              providerId={provider.providerId}
              label={provider.label}
              busy={busy}
              hasKey={snapshot.savedKeys.has(provider.providerId)}
              inCatalog={snapshot.catalog.some((entry) => entry.providerId === provider.providerId)}
              selectedModel={selection?.providerId === provider.providerId ? selection.modelId : undefined}
              onSetKey={() => navigate({ kind: "add", replace: provider.providerId })}
              onRemoveKey={() => void settings.removeKey(provider.providerId)}
              onSelectModel={(modelId) => void settings.chooseModel(provider.providerId, modelId)}
              onClearRoute={() => void settings.clearRoute()}
            />
          )}
        </div>
      </div>
    </>
  );
}

type ModelRead =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "loaded"; models: Awaited<ReturnType<typeof loadDesktopProviderModels>> };

interface DetailsProps {
  client: AppServerClient;
  providerId: ProviderId;
  label: string;
  busy: boolean;
  hasKey: boolean;
  inCatalog: boolean;
  selectedModel?: string;
  onSetKey: () => void;
  onRemoveKey: () => void;
  onSelectModel: (modelId: string) => void;
  onClearRoute: () => void;
}

function ApiProviderDetails({
  client, providerId, label, busy, hasKey, inCatalog, selectedModel,
  onSetKey, onRemoveKey, onSelectModel, onClearRoute,
}: DetailsProps) {
  const id = useId();
  const [read, setRead] = useState<ModelRead>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!hasKey || !inCatalog) return;
    let observing = true;
    setRead({ kind: "loading" });
    void loadDesktopProviderModels(client, providerId).then((models) => {
      if (observing) setRead({ kind: "loaded", models });
    }).catch(() => {
      if (observing) setRead({ kind: "unavailable" });
    });
    return () => { observing = false; };
  }, [client, hasKey, inCatalog, providerId, retry]);

  const models = read.kind === "loaded" ? read.models : [];

  return (
    <>
      <h4 className="desktop-provider-name"><ProviderIcon providerId={providerId} />{label}</h4>
      <section className="desktop-provider-setting" aria-labelledby={`${id}-key`}>
        <div>
          <h5 id={`${id}-key`}>API key</h5>
          <p>{hasKey ? "Saved on this device." : "No API key saved on this device."}</p>
        </div>
        <div className="desktop-provider-actions">
          {inCatalog && <button type="button" disabled={busy} onClick={onSetKey}>{hasKey ? "Replace key" : "Save a key"}</button>}
          {hasKey && <button type="button" disabled={busy} onClick={onRemoveKey}>Remove key</button>}
        </div>
      </section>
      {(selectedModel || (hasKey && inCatalog)) && (
        <section className="desktop-provider-setting" aria-labelledby={`${id}-model`}>
          <div>
            <h5 id={`${id}-model`}>Inference model</h5>
            {selectedModel && models.length === 0 && <p>{selectedModel}</p>}
          </div>
          {hasKey && inCatalog ? (
            read.kind === "loading" ? <p role="status">Loading models…</p>
              : read.kind === "unavailable" ? (
                <div className="desktop-provider-actions">
                  <p role="alert">Models could not be loaded.</p>
                  <button type="button" disabled={busy} onClick={() => setRetry((value) => value + 1)}>Retry</button>
                </div>
              ) : models.length > 0 ? (
                <select
                  aria-label="Inference model"
                  value={selectedModel ?? ""}
                  disabled={busy}
                  onChange={(event) => onSelectModel(event.currentTarget.value)}
                >
                  {!selectedModel && <option value="" disabled>Choose a model</option>}
                  {selectedModel && !models.some((model) => model.id === selectedModel) && (
                    <option value={selectedModel} disabled>{selectedModel} (saved selection)</option>
                  )}
                  {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
                </select>
              ) : <p role="status">No available models.</p>
          ) : <button type="button" disabled={busy} onClick={onClearRoute}>Clear selection</button>}
        </section>
      )}
    </>
  );
}
