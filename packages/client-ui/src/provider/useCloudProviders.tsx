import { useEffect, useState } from "react";
import { Cloud } from "lucide-react";
import { AgentProviderDialog } from "../harness/AgentProviderDialog.js";
import { AgentProviderKey } from "../harness/AgentProviderKey.js";
import { apiKeyProviders, isUsableCredential, type ProviderSettingsPort } from "./ProviderSettingsPort.js";

// The dialog lives outside the composer form. A different account, workspace
// or session must never inherit an open form or its unsaved credential.
export function useCloudProviders(provider: ProviderSettingsPort, active: boolean, manage: () => void) {
  const scope = active && provider.credentialStorage === "cloud" ? provider.credentialScopeKey : undefined;
  const [dialog, setDialog] = useState<{ scope: string }>();
  useEffect(() => {
    setDialog(current => current?.scope === scope ? current : undefined);
  }, [scope]);

  function openCloudProviders() {
    if (scope && provider.status === "ready" && provider.catalog.length) setDialog({ scope });
    else manage();
  }

  if (!dialog || dialog.scope !== scope) return { openCloudProviders, providerDialog: null };
  const close = () => setDialog(current => current === dialog ? undefined : current);
  const edit = () => { close(); manage(); };
  const entries = apiKeyProviders(provider.catalog).map(({ providerId, displayName }) => ({
    id: providerId,
    name: displayName,
    connected: provider.credentials.some(key => key.providerId === providerId && isUsableCredential(key)),
  }));
  const device = provider.deviceKeys;
  const providerDialog = <AgentProviderDialog
    entries={entries}
    close={close}
    renderProvider={id => {
      const saved = provider.credentials.filter(item => item.providerId === id);
      if (saved.length) return <>
        {saved.map(item => <div key={item.credentialId} className="text-sm text-zinc-300">
          {[item.label, item.keyFingerprint, isUsableCredential(item) ? "Connected in Cloud" : "Reconnect in Providers"].filter(Boolean).join(" · ")}
        </div>)}
        <button type="button" className="lc-key-action" onClick={edit}>Manage saved keys</button>
      </>;
      if (provider.status === "error") return <p role="alert">Couldn’t check saved keys. Reopen Providers to retry.</p>;
      return <>
        {device?.providers.some(item => item.providerId === id) && <button type="button"
          className="lc-key-action" data-cloud-key={id} data-cloud-workspace={device.workspaceId}
          disabled={Boolean(device.pendingProviderId)} onClick={() => device.requestCopy(id)}>
          <Cloud size={14} />{device.pendingProviderId === id ? "Connecting…" : "Use device key in Cloud"}
        </button>}
        {device?.error && <p role="alert">{device.error}</p>}
        {!device?.pendingProviderId && <AgentProviderKey provider={provider} ids={[id]}
          save={provider.connectCredential} done={close} />}
      </>;
    }}
    footer={<div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-400">
      <span className="inline-flex items-center gap-2"><Cloud size={15} /> Cloud workspace</span>
      <button type="button" className="lc-key-action" onClick={edit}>Provider settings</button>
    </div>}
  />;
  return { openCloudProviders, providerDialog };
}
