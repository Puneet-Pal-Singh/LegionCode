import { useCallback } from "react";
import { createProviderProductPolicy } from "@repo/shared-types";
import { ModelPickerPopover, type ModelPickerHarness } from "../provider/ModelPickerPopover.js";
import { isUsableCredential, type ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { PreferenceControl, PreferenceGroupView } from "./PreferenceControls.js";
import { updateDevicePreferences, useDevicePreferences } from "./devicePreferences.js";

const policy = createProviderProductPolicy("production");

export function NewChatSettings({ provider, localModels, isVisible, onConnect, onModels }: {
  provider: ProviderSettingsPort;
  localModels?: readonly ModelPickerHarness[];
  isVisible: (id: string) => boolean;
  onConnect: () => void;
  onModels: () => void;
}) {
  const settings = useDevicePreferences();
  const local = provider.credentialStorage === "device";
  const agent = local ? settings.newChatAgent : null;
  const credentials = provider.credentials.filter(item => isUsableCredential(item) && isVisible(item.providerId));
  const defaults = local ? null : provider.preferences;
  const { providerModels, loadProviderModels } = provider;
  const ensure = useCallback(async (id: string) => {
    if (!providerModels[id]) await loadProviderModels(id);
  }, [providerModels, loadProviderModels]);

  return <PreferenceGroupView title="New chats">
    <div className="lc-preference-row">
      <div className="lc-preference-copy">
        <span>Default model</span>
        <p>{local ? "Used for new local chats on this device." : "Used for new chats in this Cloud workspace."}</p>
      </div>
      <ModelPickerPopover policy={policy} catalog={provider.catalog.filter(item => isVisible(item.providerId))}
        credentials={credentials} providerModels={providerModels} visibleModelIds={provider.visibleModelIds}
        selectedProviderId={defaults?.defaultProviderId ?? provider.selectedProviderId}
        selectedModelId={defaults?.defaultModelId ?? provider.selectedModelId}
        harnesses={localModels?.filter(item => item.openTerminal)} harnessChoice={agent ?? undefined}
        onHarnessChoice={local ? choice => {
          if (!choice) return;
          const { harnessId, modelId, effort } = choice;
          if (harnessId === "codex" || harnessId === "opencode" || harnessId === "claude" || harnessId === "antigravity")
            updateDevicePreferences({ newChatAgent: { harnessId, modelId, effort } });
        } : undefined}
        onSelectModel={async (providerId, modelId) => {
          const matches = credentials.filter(item => item.providerId === providerId);
          const key = matches.find(item => item.credentialId === provider.selectedCredentialId) ?? matches[0];
          if (!key) throw new Error("Connect the provider first.");
          await provider.applySessionSelection({ providerId, modelId, credentialId: key.credentialId, rememberForNewChats: true });
          if (local) updateDevicePreferences({ newChatAgent: null });
          return "close";
        }}
        isLoading={provider.status === "loading"} onEnsureSelectedProviderModels={ensure}
        onConnectProvider={onConnect} onManageModels={onModels} />
    </div>
    {provider.error && <p role="alert" className="lc-settings-note">{provider.error}</p>}
    {!credentials.length && !agent && provider.status !== "loading" && <div className="lc-preference-row">
      <div className="lc-preference-copy"><p>Connect a provider to use API models.</p></div>
      <button type="button" className="lc-key-action" onClick={onConnect}>Providers</button>
    </div>}
    {agent && <div className="lc-preference-row">
      <div className="lc-preference-copy"><p>Sending opens a preview for the local agent’s terminal. The agent uses its own account.</p></div>
      <button type="button" className="lc-key-action" onClick={() => updateDevicePreferences({ newChatAgent: null })}>Use API models</button>
    </div>}
    {!agent && <PreferenceControl field={{
      id: "newChatPermissions", label: "Permissions", description: "Used for new LegionCode chats on this device. Workspace restrictions still apply.",
      options: { default: "Default", ask_always: "Ask for approval", auto_for_safe: "Approve for me" },
    }} value={settings.newChatPermissions} onChange={value => updateDevicePreferences({
      newChatPermissions: value === "ask_always" || value === "auto_for_safe" ? value : "default",
    })} />}
  </PreferenceGroupView>;
}
