import { WebMcpSettings } from "../mcp/WebMcpSettings";
import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CloudAccount,
  HarnessConnectionSettings,
  OpenCodeGoAllowance,
  SharedSettingsDialog,
  type SharedSettingsDialogProps,
  useCloudHarnessConnectionLoader,
  type HarnessConnectionSettingsProps,
} from "@legioncode/client-ui";
import { useAuth } from "../../contexts/AuthContext";
import { useProviderStore } from "../../hooks/useProviderStore.js";
import type { SettingsSection } from "../../lib/settings-dialog-events.js";
import { resolveWebProviderProductPolicy } from "../../lib/provider-product-policy";
import { canShowProviderInPrimaryUi } from "@repo/shared-types";
import type { AppServerClient, HookSettingsAuditReadModel } from "@legioncode/sdk";
import { providerSettingsAdapter } from "../provider/providerSettingsAdapter";
import { ComposerSettingsSection } from "./ComposerSettingsSection";
import { ArchivedChatsSettings } from "./ArchivedChatsSettings";
import { HooksSettingsPanel } from "./HooksSettingsPanel";
const policy = resolveWebProviderProductPolicy();
const isProviderVisible = (providerId: string) =>
  canShowProviderInPrimaryUi(policy, providerId);
type HarnessConnectionSettingsClientWithInventory =
  NonNullable<HarnessConnectionSettingsProps["client"]> & Pick<AppServerClient, "listHarnessConnections" | "checkOpenCodeGoQuota">;

interface SettingsDialogProps {
  isOpen: boolean;
  runId?: string;
  workspaceId?: string | null;
  harnessClient?: HarnessConnectionSettingsClientWithInventory | null;
  harnessScope?: HarnessConnectionSettingsProps["scope"];
  harnessAccountId?: string | null;
  hookAudits?: readonly HookSettingsAuditReadModel[];
  environment?: SharedSettingsDialogProps["environment"];
  initialSection?: SettingsSection;
  onUnarchiveSession?: (sessionId: string) => Promise<void>;
  onClose: () => void;
}
export function SettingsDialog({
  isOpen,
  runId,
  workspaceId = null,
  harnessClient = null,
  harnessScope = null,
  harnessAccountId = null,
  hookAudits = [],
  initialSection = "general",
  environment,
  onUnarchiveSession = async () => undefined,
  onClose,
}: SettingsDialogProps) {
  const store = useProviderStore(runId, undefined, workspaceId);
  const provider = providerSettingsAdapter(store);
  // Retain an in-flight setup's identity when agent settings are hidden or closed.
  const [harnessContainer] = useState(() => document.createElement("div"));
  const harnessSlot = useRef<HTMLDivElement | null>(null);
  const [harnessAttached, setHarnessAttached] = useState(false);
  const loadHarnessConnections = useCloudHarnessConnectionLoader(
    harnessAccountId ? harnessClient : null,
    harnessScope,
  );
  const mountHarnessSettings = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(harnessContainer);
    else if (harnessContainer.parentNode === harnessSlot.current) harnessContainer.remove();
    harnessSlot.current = slot;
    setHarnessAttached(Boolean(slot?.isConnected));
  }, [harnessContainer]);

  return (
    <>
      {harnessScope && createPortal(
        <HarnessConnectionSettings
          key={JSON.stringify([harnessAccountId, harnessScope?.workspaceId, harnessScope?.environmentId])}
          client={harnessClient}
          scope={harnessScope}
          placement="cloud"
          cloudProvider={harnessScope.workspaceId === workspaceId ? { ...provider, catalog: provider.catalog.filter(p => isProviderVisible(p.providerId)) } : undefined}
          loadConnections={loadHarnessConnections}
          openCodeAllowance={harnessAccountId && harnessClient?.listHarnessConnections && harnessClient.checkOpenCodeGoQuota
            ? <OpenCodeGoAllowance client={harnessClient} scope={harnessScope} />
            : undefined}
          active={isOpen && harnessAttached && Boolean(harnessClient && harnessScope)}
        />,
        harnessContainer,
      )}
      <SharedSettingsDialog
        key={JSON.stringify([harnessAccountId, workspaceId])}
        isOpen={isOpen}
        onClose={onClose}
        initialSection={initialSection}
        environment={environment}
        mcpContent={<WebMcpSettings />}
        accountContent={<WebCloudAccount />}
        gitAvailable
        provider={provider}
        isProviderVisible={isProviderVisible}
        agentConnections={harnessScope ? <div ref={mountHarnessSettings} /> :
          <p role="status" className="lc-settings-note">Open a connected cloud project to manage its coding agents.</p>}
        composerSettings={<ComposerSettingsSection />}
        archivedContent={
          <ArchivedChatsSettings
            isActive
            onUnarchiveSession={onUnarchiveSession}
          />
        }
        hooksContent={
          <HooksSettingsPanel
            isActive
            workspaceId={workspaceId}
            audits={hookAudits}
          />
        }
      />
    </>
  );
}

function WebCloudAccount() {
  const { user, isAuthenticated, isLoading, sessionCheckError, refreshSession, login, logout } = useAuth();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const busy = pending || isLoading;
  const signedIn = isAuthenticated && Boolean(user);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch {
      setError("The account change could not be confirmed. Refresh your sign-in status and try again.");
    } finally {
      setPending(false);
    }
  };
  const status = busy ? "Checking account…" : sessionCheckError ? "Unable to verify account. Refresh to retry."
    : signedIn ? "Signed in as " + user?.login : "Sign in with GitHub to access cloud workspaces.";
  return <CloudAccount status={status} signedIn={signedIn} busy={busy} checking={busy} error={error}
    description="Your GitHub account determines which repositories are available in the cloud."
    refresh={() => void run(refreshSession)} toggle={() => signedIn ? void run(logout) : login()}
    reauthorize={() => login(true)} />;
}
