import type { DesktopBuildInfo } from "../../shared/desktop-api";
import { DesktopAgentSettings } from "./DesktopAgentSettings";
import { useDesktopProviderSettings } from "./useDesktopProviderSettings";
import { DesktopHostedHooks } from "./DesktopHostedHooks";
import { DesktopStorageSettings } from "./DesktopStorageSettings";
import { DesktopBrowserSettings } from "./DesktopBrowserSettings";
import { restoreBrowserPreferences } from "./browserPreferences";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import { createPortal } from "react-dom";
import { WorkspaceScopeIdSchema, type HarnessStatusRequest } from "@repo/platform-protocol";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArchivedChatsSettingsView,
  ComposerSettingsSection,
  HooksSettingsView,
  HarnessConnectionSettings,
  OpenCodeGoAllowance,
  useCloudHarnessConnectionLoader,
  SharedSettingsDialog,
  updateComposerPreferences,
  useComposerPreferences,
  type ProviderSettingsPort,
  type SettingsSection, type SetupChat,
} from "@legioncode/client-ui";
import type { AppServerClient, HostedSession } from "@legioncode/sdk";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";

type ArchivedClient = Pick<AppServerClient, "listArchivedSessions" | "unarchiveSession" | "deleteArchivedSession">;
type AgentTarget = {
  client: AppServerClient;
  workspaceId: HarnessStatusRequest["workspaceId"];
  accountKey: string;
};
type AgentHandshake = { target: AgentTarget; attempt: number } & (
  | { state: "ready"; scope: HarnessStatusRequest }
  | { state: "error" }
);

export interface DesktopHostedSettingsDialogProps {
  readonly build: DesktopBuildInfo;
  readonly openSetup?: (chat: SetupChat) => Promise<void>;
  readonly open: boolean;
  readonly active: boolean;
  readonly onClose: () => void;
  readonly provider: ProviderSettingsPort;
  readonly hostedAccount: DesktopHostedAccountControls;
  /** Account-scoped hosted client, independent of the selected provider workspace. */
  readonly client: ArchivedClient | null;
  readonly workspaceClient?: AppServerClient | null;
  readonly workspaceId?: string | null;
  readonly initialSection?: SettingsSection;
  readonly onAddProject?: () => void;
  readonly onSessionsChanged?: () => void | Promise<void>;
}

/** Hosted commands and a metadata-only offer to copy a device key. */
export function DesktopHostedSettingsDialog({ build, openSetup, open, active, onClose, provider, hostedAccount,
  client, workspaceClient = null, workspaceId = null, initialSection = "general", onAddProject, onSessionsChanged }: DesktopHostedSettingsDialogProps) {
  const navigation = useProjectNavigation();
  const preferences = useComposerPreferences();
  const isOpen = open && active;
  const [container] = useState(() => document.createElement("div"));
  const [attached, setAttached] = useState(false);
  const [handshake, setHandshake] = useState<AgentHandshake | null>(null);
  const [attempt, setAttempt] = useState(0);
  const snapshot = hostedAccount.snapshot;
  const accountKey = snapshot?.state === "signed_in" && snapshot.account
    ? JSON.stringify([snapshot.target, snapshot.account.id, snapshot.generation])
    : null;
  const target = useMemo<AgentTarget | null>(() => {
    const workspace = WorkspaceScopeIdSchema.safeParse(workspaceId);
    return accountKey && workspaceClient && workspace.success
      ? { client: workspaceClient, workspaceId: workspace.data, accountKey }
      : null;
  }, [accountKey, workspaceClient, workspaceId]);
  const result = handshake && handshake.target === target && handshake.attempt === attempt ? handshake : null;
  const scope = result?.state === "ready" ? result.scope : null;
  const agentsActive = attached && isOpen;
  const mountAgents = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(container);
    else container.remove();
    setAttached(Boolean(slot));
  }, [container]);
  useEffect(() => {
    // Keep a confirmed scope while the panel is hidden so a pending setup can settle.
    if (!agentsActive || !target || scope) return;
    let current = true;
    void target.client.initialize().then((initialization) => {
      if (!current) return;
      if (initialization.environment !== "hosted" || !initialization.environmentId) {
        setHandshake({ target, attempt, state: "error" });
        return;
      }
      setHandshake({ target, attempt, state: "ready", scope: {
        workspaceId: target.workspaceId,
        environmentId: initialization.environmentId,
      } });
    }).catch(() => { if (current) setHandshake({ target, attempt, state: "error" }); });
    return () => { current = false; };
  }, [agentsActive, attempt, scope, target]);
  const loadConnections = useCloudHarnessConnectionLoader(target?.client ?? null, scope);
  // Keep the device profile mounted independently of hosted initialization.
  // No Cloud client or grant may be used for device keys or project access.
  const deviceProvider = useDesktopProviderSettings(null, agentsActive);
  const agents = createPortal(
    <DesktopAgentSettings
      build={build}
      active={agentsActive}
      provider={deviceProvider}
      harnessScope={null}
      requestClose={onClose}
      openLocalSettings={request => {
        onClose();
        navigation.open("local", { kind: "agent-settings", request });
      }}
      workspacePanel={kind => (
        <details className="lc-agent-disclosure">
          <summary>Cloud workspace</summary>
          {target && scope ? (
            <HarnessConnectionSettings
              key={JSON.stringify([target.accountKey, scope.workspaceId, scope.environmentId])}
              client={target.client}
              scope={scope}
              placement="cloud"
              cloudProvider={provider}
              embeddedHarness={kind}
              openCodeAllowance={<OpenCodeGoAllowance client={target.client} scope={scope} />}
              active={agentsActive}
              loadConnections={loadConnections}
            />
          ) : result?.state === "error" ? (
            <div className="grid gap-3 text-sm">
              <p role="alert">Cloud agent settings could not connect to this workspace.</p>
              <button type="button" className="ui-popover-item justify-self-start" onClick={() => setAttempt((value) => value + 1)}>
                Try again
              </button>
            </div>
          ) : (
            <p role="status" className="text-sm text-zinc-400">
              {target ? "Loading Cloud agent settings…" : accountKey
                ? "Open a Cloud workspace to manage its agent connections."
                : "Sign in to manage Cloud agent connections."}
            </p>
          )}
        </details>
      )}
    />,
    container,
  );
  return <>{agents}<SharedSettingsDialog
    key={JSON.stringify([accountKey, workspaceId])}
    isOpen={isOpen}
    onClose={onClose}
    initialSection={initialSection}
    provider={provider}
    agentConnections={<div ref={mountAgents} />}
    generalScopeDescription="Provider connections and model visibility apply to this Cloud workspace on Web and Desktop."
    environment={{ kind: "cloud", chooseProject: onAddProject,
      project: target ? { client: target.client, workspaceId: target.workspaceId,
        scopeKey: target.accountKey, openSetup, onSaved: onSessionsChanged } : undefined }}
    gitAvailable
    terminalAvailable
    storageContent={<DesktopStorageSettings />}
    browserContent={<DesktopBrowserSettings />}
    onRestoreBrowser={restoreBrowserPreferences}
    composerSettings={<ComposerSettingsSection preferences={preferences} onChange={updateComposerPreferences} />}
    archivedContent={<HostedArchivedSettings client={client} account={hostedAccount}
      enabled={isOpen} onSessionsChanged={onSessionsChanged} />}
    hooksContent={target && snapshot?.state === "signed_in" && snapshot.account
      ? <DesktopHostedHooks key={target.accountKey} accountId={snapshot.account.id}
          target={snapshot.target} generation={snapshot.generation} expectedWorkspaceId={target.workspaceId} />
      : <HooksSettingsView />}
  /></>;
}

interface ArchiveScope {
  readonly client: ArchivedClient;
  readonly accountId: string;
  readonly key: string;
  rows: HostedSession[];
  mutation: { key: string; promise: Promise<void> } | null;
}
function HostedArchivedSettings({ client, account, enabled, onSessionsChanged }: {
  client: ArchivedClient | null;
  account: DesktopHostedAccountControls;
  enabled: boolean;
  onSessionsChanged?: () => void | Promise<void>;
}) {
  const snapshot = account.snapshot;
  const accountId = snapshot?.state === "signed_in" ? snapshot.account?.id : undefined;
  const scope = useMemo<ArchiveScope | null>(() => enabled && client && accountId
    ? { client, accountId, key: JSON.stringify([snapshot?.target, accountId, snapshot?.generation]), rows: [], mutation: null }
    : null, [client, accountId, snapshot?.target, snapshot?.generation, enabled]);
  const live = useRef<ArchiveScope | null>(scope);
  const [read, setRead] = useState<{ scope: ArchiveScope; rows: HostedSession[]; loading: boolean; error: string | null } | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => { if (live.current === scope) live.current = null; };
  }, [scope]);
  useEffect(() => {
    if (!scope) return;
    let observing = true;
    setRead({ scope, rows: [], loading: true, error: null });
    void scope.client.listArchivedSessions().then((rows) => {
      if (!observing || live.current !== scope) return;
      if (rows.some((row) => row.userId !== scope.accountId || row.archivedAt === null))
        throw new Error("Hosted archived records do not match this account.");
      scope.rows = rows;
      setRead({ scope, rows, loading: false, error: null });
    }).catch(() => {
      if (observing && live.current === scope)
        setRead({ scope, rows: [], loading: false, error: "Archived Cloud chats could not be loaded. Check account access and reopen settings." });
    });
    return () => { observing = false; };
  }, [scope]);
  const requireCurrent = (): ArchiveScope => {
    if (!scope || live.current !== scope) throw new Error("Hosted archived chat scope changed.");
    return scope;
  };
  const remove = (expected: ArchiveScope, id: string): void => {
    if (live.current !== expected) return;
    expected.rows = expected.rows.filter((row) => row.id !== id);
    setRead((current) => current?.scope === expected ? { ...current, rows: expected.rows } : current);
  };
  const mutate = (id: string, operation: "restore" | "delete"): Promise<void> => {
    const expected = requireCurrent();
    const key = `${operation}:${id}`;
    if (expected.mutation) return expected.mutation.key === key ? expected.mutation.promise
      : Promise.reject(new Error("Wait for the current archived chat change to finish."));
    const row = expected.rows.find((item) => item.id === id && item.archivedAt !== null && item.userId === expected.accountId);
    if (!row) return Promise.reject(new Error("Reload archived chats before changing this conversation."));
    const promise = Promise.resolve().then(async () => {
      if (live.current !== expected) throw new Error("Hosted archived chat scope changed.");
      if (operation === "restore") {
        const restored = await expected.client.unarchiveSession(id);
        if (restored.id !== id || restored.userId !== expected.accountId || restored.archivedAt !== null ||
            restored.workspaceId !== row.workspaceId || restored.repository !== row.repository)
          throw new Error("The restored Cloud chat did not match its archived identity.");
      } else await expected.client.deleteArchivedSession(id);
      if (live.current !== expected) throw new Error("Hosted archived chat scope changed.");
      remove(expected, id);
      // A sidebar refresh failure cannot turn a confirmed mutation into another request.
      void Promise.resolve().then(onSessionsChanged).catch(() => {
        if (live.current === expected) setRead((current) => current?.scope === expected
          ? { ...current, error: "The archived chat changed, but the sidebar could not refresh. Reopen the Cloud task list." } : current);
      });
    }).catch((error: unknown) => {
      if (live.current === expected) setRead((current) => current?.scope === expected
        ? { ...current, error: "The archived Cloud chat change could not be confirmed. Reopen settings before retrying." } : current);
      throw error;
    }).finally(() => {
      if (expected.mutation?.promise === promise) expected.mutation = null;
    });
    expected.mutation = { key, promise };
    return promise;
  };
  const current = read?.scope === scope ? read : null;
  return <ArchivedChatsSettingsView
    sessions={(current?.rows ?? []).map((row) => ({ id: row.id, name: row.title, repository: row.repository,
      archivedAt: row.archivedAt, updatedAt: row.updatedAt }))}
    isLoading={Boolean(scope && (!current || current.loading))}
    error={scope ? current?.error ?? null : "Sign in to view archived Cloud chats."}
    onUnarchiveSession={(id) => mutate(id, "restore")}
    removeSession={(id) => { if (scope) remove(scope, id); }}
    deleteSession={(id) => mutate(id, "delete")}
    deletionUnavailableReason="Bulk deletion is not connected in Desktop Cloud settings. Individual archived chats can be deleted or restored."
  />;
}
