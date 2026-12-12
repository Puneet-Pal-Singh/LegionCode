import { DesktopMcpSettings } from "./DesktopMcpSettings";
import { DesktopSkillsSettings } from "./DesktopSkillsSettings";
import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions, LocalWorkspaceGrant } from "@repo/platform-protocol";
import { DesktopEntireSettings } from "./DesktopEntireSettings";
import { DesktopBrowserSettings } from "./DesktopBrowserSettings";
import { restoreBrowserPreferences } from "./browserPreferences";
import {
  SharedSettingsDialog,
  ComposerSettingsSection,
  updateComposerPreferences,
  useComposerPreferences,
  HarnessConnectionSettings,
  type HarnessConnectionSettingsProps,
  type SettingsSection,
} from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Thread } from "@repo/platform-protocol";
import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID, type DesktopBuildInfo } from "../../shared/desktop-api";
import { LocalAgentActions } from "./DesktopLocalAgents";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import { DesktopProviderProfile } from "./DesktopProviderProfile";
import { refreshProfile, changeProfile, useLocalProfiles } from "./localProviderProfiles";
import type { CatalogKind } from "../../shared/local-provider-profile";
import { DesktopArchivedSettings } from "./DesktopArchivedSettings";
import { DesktopHostedAccount } from "./DesktopHostedAccount";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { useDesktopProviderSettings } from "./useDesktopProviderSettings";


interface Props {
  localAgents?: { project: string; open: OpenLocalAgent };
  open: boolean;
  onClose: () => void;
  client: AppServerClient | null;
  ready: boolean;
  environment?: AppServerEnvironmentSnapshot;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  skillsWorkspace: LocalWorkspaceGrant | null;
  harnessScope:
    | (NonNullable<HarnessConnectionSettingsProps["scope"]> & {
        client: AppServerClient;
        grantedAt: string;
        projectName?: string;
      })
    | null;
  build: DesktopBuildInfo;
  hostedAccount?: DesktopHostedAccountControls;
  initialSection?: SettingsSection;
  onChooseWorkspace?: () => void;
  onOpenCloud?: () => void;
  onBrowseWorktrees?: () => void;
  onUnarchiveThread?: (threadId: Thread["id"]) => Promise<void>;
}

export function DesktopSettingsDialog({
  open,
  localAgents,
  onClose,
  client,
  ready,
  skillsWorkspace, environment, commandExecution,
  harnessScope,
  initialSection = "general",
  onUnarchiveThread,
  onChooseWorkspace,
  onOpenCloud,
  onBrowseWorktrees,
  hostedAccount,
  build,
}: Props) {
  const profiles = useLocalProfiles();
  const loadInstalledHarnesses = useCallback(() => window.desktop.listInstalledHarnesses(),
    [profiles.codex?.profile?.prefs.binary, profiles.opencode?.profile?.prefs.binary]);
  const [profileError, setProfileError] = useState("");
  const profileProps = (kind: CatalogKind) => {
    const data = profiles[kind];
    const prefs = data?.profile?.prefs;
    return {
      status: data?.catalog?.account?.plan ? `ChatGPT · ${data.catalog.account.plan}` : data?.catalog?.account?.label ? (kind === "codex" ? "Signed in with ChatGPT" : "Credentials configured") : undefined,
      label: prefs?.label, enabled: prefs?.enabled, version: data?.catalog?.version,
      toggle: prefs ? () => {
        void changeProfile(kind, { action: "update", changes: { enabled: !prefs.enabled } })
          .then(() => setProfileError("")).catch(() => setProfileError("Could not update the provider connection."));
      } : undefined,
      details: (instanceId?: string) => <DesktopProviderProfile key={kind} kind={kind} arch={build.arch} instanceId={instanceId} />,
    };
  };
  const provider = useDesktopProviderSettings(ready ? client : null, open);
  const [closeRequested, setCloseRequested] = useState(false);
  const requestClose = useCallback(() => {
    if (provider.visibilityBusy) setCloseRequested(true);
    else onClose();
  }, [provider.visibilityBusy, onClose]);
  // Closing invalidates the local preference scope and refreshes the composer.
  useEffect(() => {
    if (!closeRequested || (open && provider.visibilityBusy)) return;
    setCloseRequested(false);
    if (open && !provider.visibilitySaveError) onClose();
  }, [closeRequested, open, provider.visibilityBusy, provider.visibilitySaveError, onClose]);
  const preferences = useComposerPreferences();
  const [harnessContainer] = useState(() => document.createElement("div"));
  const harnessSlot = useRef<HTMLDivElement | null>(null);
  const [harnessAttached, setHarnessAttached] = useState(false);
  const mountHarnessSettings = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot) {
        slot.appendChild(harnessContainer);
      } else if (harnessContainer.parentNode === harnessSlot.current) {
        harnessContainer.remove();
      }
      harnessSlot.current = slot;
      setHarnessAttached(Boolean(slot?.isConnected));
    },
    [harnessContainer],
  );
  const currentHarnessScope =
    ready && harnessScope?.client === client ? harnessScope : null;
  const harnessKey = JSON.stringify([
    currentHarnessScope?.workspaceId,
    currentHarnessScope?.environmentId,
    currentHarnessScope?.grantedAt,
  ]);
  return (
    <>
      {createPortal(
        <HarnessConnectionSettings
          key={harnessKey}
          client={currentHarnessScope?.client ?? null}
          scope={
            currentHarnessScope
              ? {
                  workspaceId: currentHarnessScope.workspaceId,
                  environmentId: currentHarnessScope.environmentId,
                }
              : null
          }
          placement="local"
          localActions={(kind, installed) => <LocalAgentActions kind={kind} installed={installed}
            project={localAgents?.project} onOpen={localAgents ? () => {
              if (!localAgents.open(kind)) return false;
              requestClose();
              return true;
            } : undefined} />}
          loadInstalledHarnesses={loadInstalledHarnesses}
          localCodex={build.platform === "darwin" ? {
            connectionId: LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID,
            binary: profiles.codex?.profile?.binaryPath ?? (profiles.codex?.profile?.prefs.binary || "codex"),
            signIn: async () => { await changeProfile("codex", { action: "login" }); },
            verify: async () => {
              const result = await window.desktop.credential({ operation: "codex-sign-in-status" });
              return "codexSignIn" in result ? result.codexSignIn : { state: "unavailable" };
            },
            save: currentHarnessScope ? () => window.desktop.saveLocalCodexConnection({
              workspaceId: currentHarnessScope.workspaceId,
              environmentId: currentHarnessScope.environmentId,
              grantedAt: currentHarnessScope.grantedAt,
            }) : undefined,
            chooseWorkspace: onChooseWorkspace,
          } : undefined}
          localProfiles={{ ...(build.platform === "darwin" ? { codex: profileProps("codex") } : {}), opencode: profileProps("opencode") }}
          onRefreshProfiles={() => { for (const kind of ["codex","opencode"] as const) if (profiles[kind]) void refreshProfile(kind, true); }}
          active={harnessAttached && open}
        />,
        harnessContainer,
      )}
      <SharedSettingsDialog
        isOpen={open}
        onClose={requestClose}
        initialSection={initialSection}
        provider={provider}
        agentConnections={<div className="grid gap-4">
          {profileError && <p role="alert">{profileError}</p>}
          <div ref={mountHarnessSettings} />
        </div>}
        generalScopeDescription="Model visibility is saved for this workspace, or on this device when no workspace is open."
        environment={{ kind: "local", name: skillsWorkspace?.displayName, status: environment,
          commandExecution, chooseProject: onChooseWorkspace, openCloud: onOpenCloud }}
        onBrowseWorktrees={onBrowseWorktrees}
        gitAvailable
        terminalAvailable
        accountContent={<DesktopHostedAccount controls={hostedAccount} onOpenCloud={onOpenCloud} />}
        browserContent={<DesktopBrowserSettings />}
        onRestoreBrowser={restoreBrowserPreferences}
        composerSettings={<ComposerSettingsSection preferences={preferences} onChange={updateComposerPreferences} />}
        mcpContent={<DesktopMcpSettings />}
        skillsContent={<DesktopSkillsSettings client={ready ? client : null} workspace={skillsWorkspace} />}
        archivedContent={
          <DesktopArchivedSettings
            client={client}
            ready={ready && open}
            onUnarchiveThread={onUnarchiveThread}
          />
        }
        hooksContent={
          <DesktopEntireSettings key={harnessKey} scope={currentHarnessScope}
            projectName={currentHarnessScope?.projectName} />
        }
      />
    </>
  );
}
