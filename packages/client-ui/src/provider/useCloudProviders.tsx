import { useContext, useEffect, useState } from "react";
import { Bot, Cloud, Settings, SlidersHorizontal } from "lucide-react";
import { OpenCloudDraft } from "../harness/CloudAgentProvider.js";
import { ComposerSnapshot } from "../harness/composerHandoff.js";
import { HandoffHistory } from "../harness/handoffHistory.js";
import { AgentProviderDialog } from "../harness/AgentProviderDialog.js";
import { AgentProviderKey } from "../harness/AgentProviderKey.js";
import { apiKeyProviders, isUsableCredential, type ProviderSettingsPort } from "./ProviderSettingsPort.js";

type CloudActions = {
  providers: () => void;
  agents?: () => void;
  models: () => void;
};

function CloudProviderFooter({ actions, close }: { actions: CloudActions; close: () => void }) {
  const { agents } = actions;
  const openDraft = useContext(OpenCloudDraft);
  const snapshot = useContext(ComposerSnapshot);
  const history = useContext(HandoffHistory);
  const launch = (action: () => void) => { close(); action(); };
  const item = "inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-white/5 hover:text-white";
  return <div className="flex flex-wrap items-center justify-between border-t border-white/10 pt-2 text-[13px] text-zinc-300">
    {openDraft && <button type="button" className={item} onClick={() => launch(() => openDraft(snapshot(), history(), actions.agents))}>
      <Cloud size={15} /> Cloud agents
    </button>}
    {agents && <button type="button" className={item} onClick={() => launch(agents)}>
      <Bot size={15} /> Coding agents
    </button>}
    <button type="button" className={item} onClick={() => launch(actions.models)}>
      <SlidersHorizontal size={15} /> Manage models
    </button>
    <button type="button" className={item} onClick={() => launch(actions.providers)}>
      <Settings size={15} /> Provider settings
    </button>
  </div>;
}

// The dialog lives outside the composer form. A different account, workspace
// or session must never inherit an open form or its unsaved credential.
export function useCloudProviders(provider: ProviderSettingsPort, active: boolean, actions: CloudActions) {
  const scope = active && provider.credentialStorage === "cloud" ? provider.credentialScopeKey : undefined;
  const [dialog, setDialog] = useState<{ scope: string; initialProviderId?: string }>();
  useEffect(() => {
    setDialog(current => current?.scope === scope ? current : undefined);
  }, [scope]);

  const openCloudProviders = () => openCloudProvider();
  function openCloudProvider(initialProviderId?: string) {
    if (scope && provider.status === "ready" && provider.catalog.length) setDialog({ scope, initialProviderId });
    else actions.providers();
  }

  if (!dialog || dialog.scope !== scope) return { openCloudProvider, openCloudProviders, providerDialog: null };
  const close = () => setDialog(current => current === dialog ? undefined : current);
  const edit = () => { close(); actions.providers(); };
  const entries = apiKeyProviders(provider.catalog).map(({ providerId, displayName }) => ({
    id: providerId,
    name: displayName,
    apiKey: true,
    connected: provider.credentials.some(key => key.providerId === providerId && isUsableCredential(key)),
  }));
  const device = provider.deviceKeys;
  const providerDialog = <AgentProviderDialog
    initialProviderId={dialog.initialProviderId}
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
    footer={<CloudProviderFooter actions={actions} close={close} />}
  />;
  return { openCloudProvider, openCloudProviders, providerDialog };
}
