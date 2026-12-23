import { useCallback, useEffect, useState } from "react";
import {
  HarnessConnectionSettings,
  type HarnessConnectionSettingsProps,
  type DeviceAgentRequest,
} from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { LOCAL_CODEX_SUBSCRIPTION_CONNECTION_ID, type DesktopBuildInfo } from "../../shared/desktop-api";
import type { useDesktopProviderSettings } from "./useDesktopProviderSettings";
import { LocalAgentActions } from "./DesktopLocalAgents";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import { CatalogKind } from "../../shared/local-provider-profile";
import { DesktopProviderProfile } from "./DesktopProviderProfile";
import { refreshProfile, useLocalProfiles } from "./localProviderProfiles";

export interface DesktopAgentSettingsProps {
  deviceAgent?: DeviceAgentRequest;
  localAgents?: { project: string; open: OpenLocalAgent };
  harnessScope:
    | (NonNullable<HarnessConnectionSettingsProps["scope"]> & {
        client: AppServerClient;
        grantedAt: string;
        projectName?: string;
      })
    | null;
  build: DesktopBuildInfo;
  active: boolean;
  provider: ReturnType<typeof useDesktopProviderSettings>;
  onChooseWorkspace?: () => void;
  requestClose: () => void;
  workspacePanel?: HarnessConnectionSettingsProps["workspacePanel"];
  openLocalSettings?: (request: DeviceAgentRequest) => void;
}

export function DesktopAgentSettings({
  active, build, provider, deviceAgent, localAgents, onChooseWorkspace, requestClose,
  harnessScope: currentHarnessScope, workspacePanel, openLocalSettings,
}: DesktopAgentSettingsProps) {
  const profiles = useLocalProfiles();
  const loadInstalledHarnesses = useCallback(() => window.desktop.listInstalledHarnesses(),
    [profiles.codex?.profile?.prefs.binary, profiles.opencode?.profile?.prefs.binary, profiles.claude?.profile?.prefs.binary, profiles.antigravity?.profile?.prefs.binary]);
  const deviceKeyStatus = provider.credentials.some(key => key.providerId === "openai" && key.status === "present")
    ? "Saved" : provider.status === "error" ? "Unavailable" : provider.status === "ready" ? "Not saved" : "Checking…";
  const localProfiles: HarnessConnectionSettingsProps["localProfiles"] = {};
  for (const kind of CatalogKind.options) {
    if (kind === "codex" && build.platform !== "darwin") continue;
    const cliSettings = openLocalSettings && (
      <button type="button" className="lc-key-action" onClick={() => openLocalSettings({ harness: kind, method: "cli" })}>
        Open local settings
      </button>
    );
    localProfiles[kind] = options => <DesktopProviderProfile kind={kind} provider={provider}
      initialMethod={deviceAgent?.harness === kind ? deviceAgent.method : undefined}
      setup={integration => cliSettings ?? <SignInAction verify={profiles[kind]?.catalog?.access === "verify"} kind={kind} chooseWorkspace={onChooseWorkspace} launch={localAgents ? () => {
        if (!localAgents.open(kind, undefined, undefined, undefined, integration ?? true)) return false;
        requestClose();
        return true;
      } : undefined} />}
      arch={build.arch} {...options} actions={cliSettings ?? options.actions} chooseWorkspace={onChooseWorkspace}
      savedKeyStatus={kind === "codex" && active && (currentHarnessScope ? (
        <LocalCodexKeyStatus key={JSON.stringify([currentHarnessScope.workspaceId, currentHarnessScope.grantedAt,
          currentHarnessScope.environmentId])} scope={currentHarnessScope} revision={provider.credentials} />
      ) : <span role="status">{deviceKeyStatus}</span>)}
      saveProject={kind === "codex" && currentHarnessScope ? () => window.desktop.saveLocalCodexConnection({
        workspaceId: currentHarnessScope.workspaceId,
        environmentId: currentHarnessScope.environmentId,
        grantedAt: currentHarnessScope.grantedAt,
      }) : undefined} />;
  }
  const harnessKey = JSON.stringify([
    currentHarnessScope?.workspaceId,
    currentHarnessScope?.environmentId,
    currentHarnessScope?.grantedAt,
  ]);
  return (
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
      workspacePanel={workspacePanel}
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
      active={active}
    />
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
  scope: NonNullable<DesktopAgentSettingsProps["harnessScope"]>;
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
