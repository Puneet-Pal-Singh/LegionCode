import { DesktopMcpSettings } from "./DesktopMcpSettings";
import { DesktopSkillsSettings } from "./DesktopSkillsSettings";
import type { LocalTurnConfigurationOptions, LocalWorkspaceGrant } from "@repo/platform-protocol";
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
  type DeviceAgentRequest,
  type SettingsSection,
} from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Thread } from "@repo/platform-protocol";
import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID, type DesktopBuildInfo } from "../../shared/desktop-api";
import { LocalAgentActions } from "./DesktopLocalAgents";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import { CatalogKind } from "../../shared/local-provider-profile";
import { DesktopProviderProfile } from "./DesktopProviderProfile";
import { refreshProfile, useLocalProfiles } from "./localProviderProfiles";
import { DesktopArchivedSettings } from "./DesktopArchivedSettings";
import { useDesktopProviderSettings } from "./useDesktopProviderSettings";


interface Props {
  deviceAgent?: DeviceAgentRequest;
  localAgents?: { project: string; open: OpenLocalAgent };
  open: boolean;
  onChooseRepository: () => void;
  onClose: () => void;
  client: AppServerClient | null;
  ready: boolean;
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
  initialSection?: SettingsSection;
  onChooseWorkspace?: () => void;
  onOpenCloud?: () => void;
  onBrowseWorktrees?: () => void;
  onUnarchiveThread?: (threadId: Thread["id"]) => Promise<void>;
}

export function DesktopSettingsDialog({
  open,
  deviceAgent,
  localAgents,
  onChooseRepository,
  onClose,
  client,
  ready,
  skillsWorkspace, commandExecution,
  harnessScope,
  initialSection = "general",
  onUnarchiveThread,
  onChooseWorkspace,
  onOpenCloud,
  onBrowseWorktrees,
  build,
}: Props) {
  const profiles = useLocalProfiles();
  const loadInstalledHarnesses = useCallback(() => window.desktop.listInstalledHarnesses(),
    [profiles.codex?.profile?.prefs.binary, profiles.opencode?.profile?.prefs.binary, profiles.claude?.profile?.prefs.binary, profiles.antigravity?.profile?.prefs.binary]);
  const currentHarnessScope =
    ready && harnessScope?.client === client ? harnessScope : null;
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
  const localProfiles: HarnessConnectionSettingsProps["localProfiles"] = {};
  for (const kind of CatalogKind.options) {
    if (kind === "codex" && build.platform !== "darwin") continue;
    localProfiles[kind] = options => <DesktopProviderProfile kind={kind} provider={provider}
      initialMethod={deviceAgent?.harness === kind ? deviceAgent.method : undefined}
      setup={integration => <SignInAction verify={profiles[kind]?.catalog?.access === "verify"} kind={kind} chooseWorkspace={onChooseWorkspace} launch={localAgents ? () => {
        if (!localAgents.open(kind, undefined, undefined, undefined, integration ?? true)) return false;
        requestClose();
        return true;
      } : undefined} />}
      arch={build.arch} {...options} chooseWorkspace={onChooseWorkspace}
      savedKeyStatus={kind === "codex" && currentHarnessScope && open ? (
        <LocalCodexKeyStatus key={JSON.stringify([currentHarnessScope.workspaceId, currentHarnessScope.grantedAt,
          currentHarnessScope.environmentId])} scope={currentHarnessScope} revision={provider.credentials} />
      ) : undefined}
      saveProject={kind === "codex" && currentHarnessScope ? () => window.desktop.saveLocalCodexConnection({
        workspaceId: currentHarnessScope.workspaceId,
        environmentId: currentHarnessScope.environmentId,
        grantedAt: currentHarnessScope.grantedAt,
      }) : undefined} />;
  }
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
  const harnessKey = JSON.stringify([
    currentHarnessScope?.workspaceId,
    currentHarnessScope?.environmentId,
    currentHarnessScope?.grantedAt,
  ]);
  const mcpWorkspace = ready ? skillsWorkspace : null;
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
          deviceAgent={deviceAgent}
          localActions={(kind, installed) => <LocalAgentActions kind={kind} installed={installed}
            project={localAgents?.project} onOpen={localAgents ? () => {
              if (!localAgents.open(kind)) return false;
              requestClose();
              return true;
            } : undefined} />}
          loadInstalledHarnesses={loadInstalledHarnesses}
          openInstallGuide={kind => window.desktop.openAgentInstallGuide(kind)}
          localCodexConnectionId={build.platform === "darwin" ? LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID : undefined}
          localProfiles={localProfiles}
          onRefreshProfiles={kind => {
            if (kind === "opencode" || kind === "claude" || kind === "antigravity" || (kind === "codex" && build.platform === "darwin"))
              void refreshProfile(kind, true);
          }}
          active={harnessAttached && open}
        />,
        harnessContainer,
      )}
      <SharedSettingsDialog
        isOpen={open}
        onClose={requestClose}
        initialSection={initialSection}
        provider={provider}
        agentConnections={<div ref={mountHarnessSettings} />}
        generalScopeDescription="Model visibility is saved for this workspace, or on this device when no workspace is open."
        environment={{ kind: "local",
          commandExecution, chooseRepository: onChooseRepository, openCloud: onOpenCloud }}
        onBrowseWorktrees={onBrowseWorktrees}
        gitAvailable
        terminalAvailable
        browserContent={<DesktopBrowserSettings />}
        onRestoreBrowser={restoreBrowserPreferences}
        composerSettings={<ComposerSettingsSection preferences={preferences} onChange={updateComposerPreferences} />}
        mcpContent={<DesktopMcpSettings
          key={JSON.stringify([mcpWorkspace?.workspaceId, mcpWorkspace?.grantedAt])}
          project={mcpWorkspace ? {
            id: mcpWorkspace.workspaceId, name: mcpWorkspace.displayName || "Current project",
          } : undefined}
        />}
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

function SignInAction({kind, launch, chooseWorkspace, verify}: {verify: boolean; kind: CatalogKind; launch?: () => boolean; chooseWorkspace?: () => void}) {
  const [failed, setFailed] = useState(false);
  const label = {codex: "Run codex login", claude: "Sign in with Claude Code", antigravity: verify ? "Verify Google account" : "Sign in with Google", opencode: "Connect via CLI"}[kind];
  if (!launch) return <div className="lc-agent-buttons">
    <p className="lp-description">Open a local project to sign in through the CLI.</p>
    {chooseWorkspace && <button className="lc-key-action" type="button" onClick={chooseWorkspace}>Open folder</button>}
  </div>;
  return <>
    <button className="lc-key-action lc-agent-primary" type="button" onClick={() => setFailed(!launch())}>{label}</button>
    {failed && <p role="alert">Could not open the CLI. Check project access and available terminals.</p>}
  </>;
}

function LocalCodexKeyStatus({ scope, revision }: {
  scope: NonNullable<Props["harnessScope"]>;
  revision: ReturnType<typeof useDesktopProviderSettings>["credentials"];
}) {
  const { client, workspaceId, environmentId } = scope;
  const [status, setStatus] = useState("Checking…");
  useEffect(() => {
    let current = true;
    setStatus("Checking…");
    if (!client.listHarnessConnections) {
      setStatus("Unavailable");
      return;
    }
    void client.listHarnessConnections({ workspaceId, environmentId, harness: "codex" }).then(result => {
      if (!current) return;
      if (result.workspaceId !== workspaceId || result.environmentId !== environmentId ||
          result.harness !== "codex" || result.availability !== "available") {
        setStatus("Unavailable");
        return;
      }
      setStatus(result.connections.some(entry => entry.providerId === "openai" && entry.status === "saved")
        ? "Saved" : "Not saved");
    }).catch(() => { if (current) setStatus("Unavailable"); });
    return () => { current = false; };
  }, [client, workspaceId, environmentId, revision]);
  return <span role="status">{status}</span>;
}
