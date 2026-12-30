import { useCallback, useEffect, useState } from "react";
import {
  HarnessConnectionSettings,
  type HarnessConnectionSettingsProps,
  type DeviceAgentRequest,
} from "@legioncode/client-ui";
import type { HarnessInstanceStatus } from "@repo/platform-protocol";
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
  const localProfiles: HarnessConnectionSettingsProps["localProfiles"] = {};
  for (const kind of CatalogKind.options) {
    if (kind === "codex" && build.platform !== "darwin") continue;
    const cliSettings = openLocalSettings && (
      <button type="button" className="lc-key-action" onClick={() => openLocalSettings({ harness: kind, method: "cli" })}>
        Open local settings
      </button>
    );
    localProfiles[kind] = ({ projectAccounts, connectKey, ...options }) => <>
      {kind !== "antigravity" && active && build.platform === "darwin" && build.arch === "arm64" &&
        (currentHarnessScope ? <LocalAgentKey key={kind} harness={kind} scope={currentHarnessScope}
          revision={provider.credentials} accounts={projectAccounts} locked={options.locked} connect={connectKey} />
          : <p className="lp-description">Open a local project to connect an API key for chat.</p>)}
      <DesktopProviderProfile kind={kind} provider={provider}
      initialMethod={deviceAgent?.harness === kind ? deviceAgent.method : undefined}
      setup={integration => cliSettings ?? <SignInAction verify={profiles[kind]?.catalog?.access === "verify"} kind={kind} chooseWorkspace={onChooseWorkspace} launch={localAgents ? () => {
        if (!localAgents.open(kind, undefined, undefined, undefined, integration ?? true)) return false;
        requestClose();
        return true;
      } : undefined} />}
      arch={build.arch} {...options} actions={cliSettings ?? options.actions} chooseWorkspace={onChooseWorkspace}
      saveProject={kind === "codex" && currentHarnessScope ? () => window.desktop.saveLocalCodexConnection({
        workspaceId: currentHarnessScope.workspaceId,
        environmentId: currentHarnessScope.environmentId,
        grantedAt: currentHarnessScope.grantedAt,
      }) : undefined} />
    </>;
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

const publicZenConnection = "opencode-public-free";

function LocalAgentKey({ scope, harness, revision, accounts, locked, connect }: {
  scope: NonNullable<DesktopAgentSettingsProps["harnessScope"]>;
  harness: "codex" | "opencode" | "claude";
  revision: ReturnType<typeof useDesktopProviderSettings>["credentials"];
  accounts: readonly HarnessInstanceStatus[];
  locked: boolean;
  connect: (connectionId: string) => void;
}) {
  const { client, workspaceId, environmentId } = scope;
  const provider = harness === "claude" ? "anthropic" : "openai";
  const [result, setResult] = useState<{ revision: typeof revision; id?: string; reason?: string }>();
  useEffect(() => {
    let current = true;
    const unavailable = () => {
      if (current) setResult({ revision, reason: "Could not check saved keys." });
    };
    if (!client.listHarnessConnections) return unavailable();
    void client.listHarnessConnections({ workspaceId, environmentId, harness }).then(response => {
      if (!current) return;
      if (response.workspaceId !== workspaceId || response.environmentId !== environmentId ||
          response.harness !== harness || response.availability !== "available") return unavailable();
      const key = response.connections.find(entry => entry.providerId === provider &&
        entry.credentialKind === "api_key" && entry.status === "saved");
      setResult({ revision, id: key?.connectionId, reason: key ? undefined : "Add a key in Providers." });
    }).catch(unavailable);
    return () => { current = false; };
  }, [client, workspaceId, environmentId, harness, provider, revision]);
  const key = result?.revision === revision ? result : undefined;
  const id = key?.id;
  const connected = id && accounts.find(item => item.connectionId === id);
  const zen = accounts.find(item => item.connectionId === publicZenConnection);
  return <>
    {harness === "opencode" && <div className="lc-agent-method">
      <div>
        <h4>OpenCode Zen · Free models</h4>
        <p role="status">{zen ? zen.reason ?? "Connected for read-only reviews" : "Read-only reviews without an API key"}</p>
      </div>
      {!zen && <button type="button" className="lc-key-action" disabled={locked}
        onClick={() => connect(publicZenConnection)}>Connect free models</button>}
    </div>}
    <div className="lc-agent-method">
      <div>
        <h4>{provider === "anthropic" ? "Anthropic" : "OpenAI"} API key for chat</h4>
        <p role="status">{!key ? "Checking saved keys…" : key.reason ??
          (connected ? connected.reason ?? "Connected to this project" : "Saved on this device")}</p>
      </div>
      {id && !connected && <button type="button" className="lc-key-action" disabled={locked}
        onClick={() => connect(id)}>Connect to project</button>}
    </div>
  </>;
}
