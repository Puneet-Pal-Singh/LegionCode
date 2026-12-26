import { useState } from "react";
import { ConnectProviderChooser } from "../provider/ConnectProviderChooser.js";
import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";

// The normal provider form owns validation and cloud storage consent. Never
// offer to replace an existing key from a different agent's setup screen.
export function AgentProviderKey({ provider, ids, save, done, cancel }: {
  provider: ProviderSettingsPort;
  ids: readonly string[];
  save: ProviderSettingsPort["connectCredential"];
  done: (providerId: string) => void;
  cancel?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const catalog = provider.catalog.filter(entry => ids.includes(entry.providerId) &&
    entry.authModes.includes("api_key") &&
    !provider.savedProviderAccess?.providerIds.includes(entry.providerId) &&
    !provider.credentials.some(c => c.providerId === entry.providerId));
  if (provider.status === "loading") return <p role="status">Checking saved keys…</p>;
  if (!catalog.length || provider.status === "idle") return (
    <div className="lc-agent-buttons"><p role="status">Manage saved keys in Providers.</p>
      {cancel && <button className="lc-key-action" type="button" onClick={cancel}>Back</button>}
    </div>
  );
  return <div className="lc-agent-key-form">
    <ConnectProviderChooser key={provider.credentialScopeKey} inlineAgent presentation="plain" showTitle={false} catalog={catalog}
      initialSelectedProviderId={catalog.length === 1 ? catalog[0]?.providerId : undefined}
      credentialStorage={provider.credentialStorage} isConnecting={pending} error={error}
      onBackToProviders={cancel} onErrorClear={() => setError(undefined)}
      onConnect={async (providerId, secret, label, config, cloudStorageConsent) => {
        if (pending || !catalog.some(item => item.providerId === providerId)) return;
        setPending(true);
        setError(undefined);
        try {
          await save({ providerId, secret, label, config, cloudStorageConsent });
          done(providerId);
        } catch {
          setError("Could not confirm the save. Check Providers before trying again.");
        } finally {
          setPending(false);
        }
      }} />
  </div>;
}
