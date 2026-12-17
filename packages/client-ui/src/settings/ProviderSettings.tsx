import { useState } from "react";
import { Bot, ChevronRight, Cloud, HardDrive, Search } from "lucide-react";
import { getLaunchSupportedProviders } from "@repo/shared-types";
import { ConnectProviderChooser } from "../provider/ConnectProviderChooser.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import { isUsableCredential, providerCredentialKey, type ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { PreferenceGroupView } from "./PreferenceControls.js";

const popular = ["openai", "anthropic", "google", "openrouter"];
const families: Record<string, string> = {
  openai: "GPT", anthropic: "Claude", google: "Gemini",
  openrouter: "Multi-provider gateway",
};

export function ProviderSettings({ provider, isVisible, onChooseProject, onAgents, onModels, onOpenCloud, selected, onSelect }: {
  provider: ProviderSettingsPort;
  isVisible: (id: string) => boolean;
  onChooseProject?: (id: string) => void;
  onAgents?: () => void;
  onOpenCloud?: () => void;
  onModels: (id: string) => void;
  selected?: string;
  onSelect: (id?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [changing, setChanging] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState("");
  const cloud = provider.credentialStorage === "cloud";
  const deviceKeys = cloud ? provider.deviceKeys : undefined;
  const pending = changing || Boolean(deviceKeys?.pendingProviderId);
  const { credentials, catalog, status } = provider;
  const locked = (provider.savedProviderAccess?.providerIds ?? [])
    .filter(id => !credentials.some(c => c.providerId === id));
  const connected = new Set([...locked, ...credentials.map(c => c.providerId)]);
  const name = (id: string) => catalog.find(entry => entry.providerId === id)?.displayName ?? id;
  const matches = (id: string, label: string) => [id, label, families[id]].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  // The built-in registry is browse-only until the host supplies its own catalog.
  const browseOnly = status === "loading" || status === "idle" || !catalog.length;
  const chooseProject = cloud && status === "idle" ? onChooseProject : undefined;
  const available = getLaunchSupportedProviders(catalog.length ? catalog : undefined).filter(entry =>
    entry.providerId !== "axis" && isVisible(entry.providerId) && entry.authModes.includes("api_key") &&
    !connected.has(entry.providerId));
  const find = (id: string) => matches(id, name(id));
  const keys = credentials.filter(c => isVisible(c.providerId) &&
    (find(c.providerId) || (c.label && matches(c.providerId, c.label))));
  const saved = locked.filter(id => isVisible(id) && find(id));
  const matching = available.filter(entry => matches(entry.providerId, entry.displayName));
  const device = matching.filter(entry => deviceKeys?.providers.some(key => key.providerId === entry.providerId));
  const providers = matching.filter(entry => !device.includes(entry));
  const top = providers.filter(entry => popular.includes(entry.providerId))
    .sort((a, b) => popular.indexOf(a.providerId) - popular.indexOf(b.providerId));
  const other = providers.filter(entry => !popular.includes(entry.providerId))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  function reset() {
    setConfirm(undefined);
    setNotice("");
    setError(undefined);
  }
  async function change(action: () => Promise<void>, message: string) {
    if (pending) return;
    reset();
    setChanging(true);
    try {
      await action();
      setNotice(message);
      setQuery("");
      onSelect();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the provider. Try again.");
    } finally {
      setChanging(false);
    }
  }

  if (selected && !browseOnly && available.some(entry => entry.providerId === selected)) {
    return <ConnectProviderChooser key={JSON.stringify([provider.credentialScopeKey, selected])} catalog={available} initialSelectedProviderId={selected}
      presentation="plain" showTitle={false} credentialStorage={provider.credentialStorage}
      isConnecting={pending} error={error} onErrorClear={() => setError(undefined)}
      onBackToProviders={() => { reset(); onSelect(); }}
      onConnect={(providerId, secret, label, config, cloudStorageConsent) =>
        change(() => provider.connectCredential({ providerId, secret, label, config, cloudStorageConsent }),
          name(providerId) + " connected. Choose which models to show in Models.")} />;
  }

  return <div className="lc-connections">
    <div className="lc-connection-heading">
      <div><h3>LegionCode API keys</h3>
        <p>{cloud
          ? "Connect a key to this workspace to use it on Web and Desktop in Cloud mode."
          : "Keys stay on this device. To use one on Web, open a Cloud project and choose Use in Cloud."}</p></div>
      <span className="lc-source-tag">{cloud ? <Cloud size={14} /> : <HardDrive size={14} />}{cloud ? "Cloud workspace" : "This device"}</span>
      {!cloud && onOpenCloud && <button type="button" className="lc-key-action" disabled={pending} onClick={onOpenCloud}>
        <Cloud size={14} /> Open Cloud
      </button>}
    </div>
    {onAgents && <button type="button" className="lc-agent-link" onClick={onAgents}>
      <Bot size={18} /><span>Using a subscription, CLI or ACP agent?</span> <strong>Coding agents</strong><ChevronRight size={15} />
    </button>}
    <label className="lc-catalog-search"><Search size={16} />
      <input type="search" aria-label="Search providers" placeholder="Search providers or model families" value={query}
        onChange={e => { setQuery(e.target.value); setConfirm(undefined); }} />
    </label>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {deviceKeys?.error && <p role="alert">{deviceKeys.error}</p>}
    {browseOnly && <p className="lc-settings-note">{status === "loading" ? "Loading connections…" : chooseProject ? "Choose a Cloud project for the provider you want to connect." : "Open a workspace to connect a provider."}</p>}
    {(keys.length > 0 || saved.length > 0) && <PreferenceGroupView title="Saved keys">
      {keys.map(credential => {
        const id = credential.providerId;
        const key = providerCredentialKey(credential);
        const label = name(id);
        const usable = isUsableCredential(credential);
        return <div className="lc-catalog-row" key={key}>
          <ProviderIcon providerId={id} />
          <div className="lc-connection-label"><strong>{label}</strong>
            <small>{[credential.label, credential.keyFingerprint, cloud ? "Cloud key" : "Device key",
              !usable ? credential.status === "revoked" ? "Revoked" : "Connection failed" :
              provider.selectedProviderId === id && (!credential.credentialId || provider.selectedCredentialId === credential.credentialId)
                ? "Selected" : null].filter(Boolean).join(" · ")}</small></div>
          {confirm === key ? <>
            <span>Remove this key?</span>
            <button type="button" className="lc-key-action" onClick={() => setConfirm(undefined)}>Cancel</button>
            <button type="button" className="lc-key-action lc-remove" disabled={pending} onClick={() => void change(
              () => provider.disconnectCredential(credential), label + " key removed.")}>Remove key</button>
          </> : <>
            {usable && cloud && !provider.credentialValidationUnavailableReason &&
              <button type="button" className="lc-key-action" disabled={pending} onClick={() => void change(
                () => provider.validateCredential(credential, "format"), label + " key format checked.")}>Check format</button>}
            {usable && <button type="button" className="lc-key-action" disabled={pending} onClick={() => onModels(id)}>Manage models</button>}
            <button type="button" className="lc-key-action" disabled={pending} onClick={() => setConfirm(key)}>Disconnect</button>
          </>}
        </div>;
      })}
      {saved.map(id => <div className="lc-catalog-row" key={id}>
        <ProviderIcon providerId={id} /><strong className="lc-connection-label">{name(id)}</strong><span>Saved · Locked</span>
      </div>)}
    </PreferenceGroupView>}
    {deviceKeys && device.length > 0 && <PreferenceGroupView title="Saved on this device">
      {device.map(({ providerId, displayName }) => <div className="lc-catalog-row" key={providerId}>
        <ProviderIcon providerId={providerId} />
        <div className="lc-connection-label"><strong>{displayName}</strong>
          <small>Save an encrypted copy in <bdi>{deviceKeys.workspaceLabel}</bdi> for Cloud runs.</small>
        </div>
        <button type="button" className="lc-key-action" disabled={pending} aria-label={"Enter another " + displayName + " key"}
          onClick={() => { reset(); onSelect(providerId); }}>Enter another key</button>
        <button type="button" className="lc-key-action" aria-haspopup="dialog" disabled={pending}
          aria-label={"Use " + displayName + " device key in Cloud"} onClick={() => { reset(); deviceKeys.requestCopy(providerId); }}>
          <Cloud size={14} /> {deviceKeys.pendingProviderId === providerId ? "Connecting…" : "Use in Cloud"}
        </button>
      </div>)}
    </PreferenceGroupView>}
    {[top, other].map((entries, index) => entries.length > 0 && (
      <PreferenceGroupView key={index} title={index ? "More providers" : "Popular providers"}>
        {entries.map(entry => <div className="lc-catalog-row" key={entry.providerId}>
          <ProviderIcon providerId={entry.providerId} />
          <div className="lc-connection-label"><strong>{entry.displayName}</strong>
            {families[entry.providerId] && !entry.displayName.includes(families[entry.providerId]!) && <span>{families[entry.providerId]}</span>}</div>
          {chooseProject ? <button type="button" className="lc-key-action"
            aria-label={"Choose project for " + entry.displayName}
            onClick={() => chooseProject(entry.providerId)}>Choose project</button> :
          <button type="button" className="lc-key-action" aria-label={"Connect " + entry.displayName}
            disabled={browseOnly || pending}
            onClick={() => { reset(); onSelect(entry.providerId); }}>Connect</button>}
        </div>)}
      </PreferenceGroupView>
    ))}
    {!matching.length && !keys.length && !saved.length && <p className="lc-settings-note">
      {query.trim() ? "No providers match your search." : "No API providers available."}</p>}
  </div>;
}
