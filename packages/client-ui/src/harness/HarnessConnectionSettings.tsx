import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { ArrowUpRight, RefreshCw, Terminal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
  HarnessGenerateRequest,
  HarnessGenerateResponse,
  HarnessInstanceStatus,
  HarnessKind,
  HarnessModelsRequest,
  HarnessModelsResponse,
  HarnessSetupRequest,
  HarnessSetupResponse,
  HarnessStatusRequest,
  HarnessStatusResponse,
} from "@repo/platform-protocol";
import {
  HarnessConnectionSetup,
  harnessLabels,
  type HarnessConnectionLoader,
  type HarnessConnectionPlacement,
} from "./HarnessConnectionSetup.js";
import {
  HarnessConnectionDetails,
  healthLabels,
  matchesScope,
} from "./HarnessConnectionDetails.js";
import type { RepositoryReader } from "./DraftRepositoryFile.js";
import { CloudAgentAuthentication, type DeviceAgentRequest } from "./CloudAgentAuthentication.js";
import { CloudAgentOptions } from "./CloudAgentOptions.js";
import { CloudAgentSession } from "./CloudAgentProvider.js";
import type { DraftTarget } from "./CloudAgentDraft.js";
import { harnessCatalog, type CatalogEntry } from "./providerConnectionCatalog.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";

/** The settings operations on the AppServerClient. */
export interface HarnessConnectionSettingsClient extends Partial<RepositoryReader> {
  generateHarnessText?(params: HarnessGenerateRequest, signal?: AbortSignal): Promise<HarnessGenerateResponse>;
  setupHarness(params: HarnessSetupRequest): Promise<HarnessSetupResponse>;
  getHarnessStatus(
    params: HarnessStatusRequest,
  ): Promise<HarnessStatusResponse>;
  getHarnessModels?(
    params: HarnessModelsRequest,
  ): Promise<HarnessModelsResponse>;
}

export interface HarnessConnectionSettingsProps {
  client: HarnessConnectionSettingsClient | null;
  scope: HarnessStatusRequest | null;
  placement: HarnessConnectionPlacement;
  /** Pause reads while hidden and retain any in-memory pending configuration. */
  active?: boolean;
  loadConnections?: HarnessConnectionLoader;
  cloudProvider?: ProviderSettingsPort;
  deviceAgent?: DeviceAgentRequest;
  /** Desktop owns the agent tabs. Workspace operations keep their own client and scope. */
  workspacePanel?: (kind: HarnessKind) => ReactNode;
  embeddedHarness?: HarnessKind;
  loadInstalledHarnesses?: () => Promise<readonly CatalogEntry["kind"][]>;
  openInstallGuide?: (kind: HarnessInstanceStatus["harness"]) => Promise<void>;
  localProfiles?: Partial<Record<CatalogEntry["kind"], (options: {
    instance?: HarnessInstanceStatus;
    onSaved: (instance: HarnessInstanceStatus) => void;
    projectAccounts: readonly HarnessInstanceStatus[];
    connectKey: (connectionId: string) => void;
    locked: boolean;
    actions: ReactNode;
    installationPrompt: ReactNode;
  }) => ReactNode>>;
  onRefreshProfiles?: (kind: CatalogEntry["kind"]) => void;
  localCodexConnectionId?: string;
  openCodeAllowance?: ReactNode;
  localActions?: (kind: HarnessInstanceStatus["harness"], installed: boolean) => ReactNode;
}

type Selection = { kind: "instance"; id: string } | { kind: "catalog"; entry: CatalogEntry };

export function HarnessConnectionSettings(props: HarnessConnectionSettingsProps) {
  return (
    <ScopedSettings
      key={JSON.stringify([
        props.scope?.workspaceId,
        props.scope?.environmentId,
        props.placement,
      ])}
      {...props}
      active={props.active ?? true}
    />
  );
}

type StatusRead = {
  state: "loading" | "error" | "ready";
  instances: readonly HarnessInstanceStatus[];
};

type SetupState =
  | { state: "idle" }
  | { state: "submitting"; request: HarnessSetupRequest }
  | { state: "unconfirmed"; request: HarnessSetupRequest }
  | { state: "saved" };

function ScopedSettings({
  client,
  scope,
  placement,
  active,
  loadConnections,
  loadInstalledHarnesses, openInstallGuide, cloudProvider,
  localProfiles, onRefreshProfiles, workspacePanel, embeddedHarness, deviceAgent,
  localCodexConnectionId, localActions, openCodeAllowance,
}: HarnessConnectionSettingsProps & { active: boolean }) {
  const [status, setStatus] = useState<StatusRead>({ state: "loading", instances: [] });
  const [installation, setInstallation] = useState<{
    state: "checking" | "found" | "error";
    kinds: readonly CatalogEntry["kind"][];
  }>({ state: "checking", kinds: [] });
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [adding, setAdding] = useState<CatalogEntry | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [setup, setSetup] = useState<SetupState>({ state: "idle" });
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const command = useRef<HarnessSetupRequest | null>(null);
  const inFlight = useRef(false);
  const workspaceId = scope?.workspaceId;
  const environmentId = scope?.environmentId;

  useLayoutEffect(() => {
    setStatus({ state: "loading", instances: [] });
    setSelection(null);
    setAdding(null);
    setDraft(null);
    setSetup(
      command.current
        ? { state: "unconfirmed", request: command.current }
        : { state: "idle" },
    );
    return () => {
      generation.current++;
      inFlight.current = false;
    };
  }, [client]);

  useLayoutEffect(() => {
    if (placement !== "local" || !deviceAgent) return;
    const tab = harnessCatalog.find(item => item.kind === deviceAgent.harness);
    if (tab) setSelection({ kind: "catalog", entry: tab });
  }, [client, deviceAgent, placement]);

  useEffect(() => {
    if (!active || !client || !workspaceId || !environmentId) return;
    let current = true;
    const readGeneration = generation.current;
    setStatus((previous) => ({ ...previous, state: "loading" }));
    const currentScope = { workspaceId, environmentId };
    const readClient = client;
    async function readStatus() {
      try {
        const { instances } = await readClient.getHarnessStatus(currentScope);
        const ids = new Set(instances.map((instance) => instance.instanceId));
        if (
          ids.size !== instances.length ||
          instances.some((instance) => !matchesScope(currentScope, instance))
        ) {
          throw new Error("Mismatched harness status");
        }
        if (current && generation.current === readGeneration)
          setStatus({ state: "ready", instances });
      } catch {
        if (current && generation.current === readGeneration)
          setStatus((previous) => ({ ...previous, state: "error" }));
      }
    }

    void readStatus();
    return () => {
      current = false;
    };
  }, [client, workspaceId, environmentId, refresh, active]);

  useEffect(() => {
    if (!active || !loadInstalledHarnesses) return;
    let current = true;
    setInstallation((previous) => ({ ...previous, state: "checking" }));
    void loadInstalledHarnesses().then(
      (kinds) => { if (current) setInstallation({ state: "found", kinds }); },
      () => { if (current) setInstallation((previous) => ({ ...previous, state: "error" })); },
    );
    return () => { current = false; };
  }, [active, loadInstalledHarnesses, refresh]);

  function reload() {
    onRefreshProfiles?.(entry.kind);
    if (client && scope) setStatus((previous) => ({ ...previous, state: "loading" }));
    setRefresh((value) => value + 1);
  }

  function showSavedInstance(instance: HarnessInstanceStatus) {
    setSetup({ state: "saved" });
    setStatus((previous) => ({
      ...previous,
      instances: [...previous.instances.filter((item) => item.instanceId !== instance.instanceId), instance],
    }));
    setSelection({ kind: "instance", id: instance.instanceId });
    reload();
  }

  async function submit(
    intent: Pick<
      HarnessSetupRequest,
      "harness" | "connectionId" | "instanceId"
    >,
  ) {
    if (!active || !client || !scope || inFlight.current) return;
    const request = command.current ?? {
      ...scope,
      ...intent,
      clientCommandId: crypto.randomUUID(),
    };
    command.current = request;
    inFlight.current = true;
    const submittedGeneration = generation.current;
    setSetup({ state: "submitting", request });

    try {
      const { instance } = await client.setupHarness(request);
      if (generation.current !== submittedGeneration) return;
      if (
        !matchesScope(request, instance) ||
        instance.harness !== request.harness ||
        instance.connectionId !== request.connectionId ||
        (request.instanceId !== undefined &&
          instance.instanceId !== request.instanceId)
      ) {
        throw new Error("Mismatched harness setup receipt");
      }
      command.current = null;
      showSavedInstance(instance);
      setAdding(null);
    } catch {
      if (generation.current === submittedGeneration)
        setSetup({ state: "unconfirmed", request });
    } finally {
      if (generation.current === submittedGeneration) inFlight.current = false;
    }
  }

  if (draft && client?.generateHarnessText && placement === "cloud") {
    return <CloudAgentSession initialTarget={draft} generate={client.generateHarnessText} initialHistory={[]}
      client={client} workspaceId={draft.scope.workspaceId} close={() => setDraft(null)} />;
  }
  const locked = setup.state === "submitting" || setup.state === "unconfirmed";
  const local = placement === "local";
  const tabs = harnessCatalog.filter(item => item.kind !== "gemini" && item.kind !== "pi");
  const embedded = local ? undefined : embeddedHarness;
  const selected = selection?.kind === "instance"
    ? status.instances.find(item => item.instanceId === selection.id)
    : undefined;
  const chosen = embedded && selected?.harness !== embedded ? undefined : selected;
  const first = (local && deviceAgent?.harness) || status.instances[0]?.harness || (local ? "codex" : undefined);
  const entry = !embedded && selection?.kind === "catalog" ? selection.entry
    : tabs.find(item => item.kind === (embedded ?? chosen?.harness ?? first)) ?? harnessCatalog[0];
  const instances = status.instances.filter(item => item.harness === entry.kind);
  const profile = local ? localProfiles?.[entry.kind] : undefined;
  const subscription = local && entry.kind === "codex" && localCodexConnectionId
    ? instances.find(item => item.connectionId === localCodexConnectionId) : undefined;
  const projectInstances = subscription ? instances.filter(item => item !== subscription) : instances;
  const selectedInstance = chosen && chosen !== subscription ? chosen : projectInstances[0];
  const installed = installation.kinds.includes(entry.kind);
  const scopeAvailable = Boolean(client && scope);
  const location = local ? "This computer" : "Cloud workspace";
  const canConnect = !local && scopeAvailable && loadConnections && scope && entry.kind !== "gemini" && entry.kind !== "pi";
  const checking = (scopeAvailable && status.state === "loading") ||
    (Boolean(loadInstalledHarnesses) && installation.state === "checking");
  const choosing = !selectedInstance || adding?.kind === entry.kind;
  const connect = canConnect && selectedInstance ? (
    <button type="button" className="lc-key-action" disabled={locked || checking}
      aria-expanded={choosing} onClick={() => setAdding(choosing ? null : entry)}>
      {choosing ? "Cancel" : "Add account"}
    </button>
  ) : null;
  const actions = local && entry.kind !== "gemini" && entry.kind !== "pi" ? localActions?.(entry.kind, installed) : null;

  const installationPrompt = local && installation.state === "found" && !installed &&
    entry.kind !== "gemini" && entry.kind !== "pi" ? (
      <AgentInstallation entry={entry} openGuide={openInstallGuide} />
    ) : null;

  const projectDetails = selectedInstance && client ? (
    <HarnessConnectionDetails
      key={selectedInstance.instanceId}
      instance={selectedInstance}
      addAccount={!profile ? connect : null}
      onDraft={placement === "cloud" && client.generateHarnessText && selectedInstance.accountLabel &&
        selectedInstance.state !== "reauthentication_required" ? target => setDraft({ ...target, agent: harnessLabels[selectedInstance.harness] }) : undefined}
      client={client}
      locked={!active || locked || status.state !== "ready"}
      location={location}
      onReconnect={() => {
        if (selectedInstance.connectionId !== null)
          void submit({
            instanceId: selectedInstance.instanceId,
            harness: selectedInstance.harness,
            connectionId: selectedInstance.connectionId,
          });
      }}
    />
  ) : null;

  const connections = <>
    {projectInstances.length > 1 && <label className="lc-agent-method">Connection
      <select className="lc-key-action" value={selectedInstance?.instanceId}
        onChange={event => setSelection({kind: "instance", id: event.target.value})}>
        {projectInstances.map((item, index) => <option value={item.instanceId} key={item.instanceId}>
          {item.accountLabel ?? `Connection ${index+1}`} · {healthLabels[item.state]}
        </option>)}
      </select>
    </label>}
    {local && projectDetails ? (
      <details className="lc-agent-disclosure">
        <summary>{subscription ? "Other project accounts" : "Project connection"}</summary>
        {projectDetails}
      </details>
    ) : projectDetails}
    {canConnect && choosing && (
      <HarnessConnectionSetup
        harness={entry.kind}
        scope={scope}
        placement={placement}
        loadConnections={loadConnections}
        provider={cloudProvider}
        onProviderSaved={reload}
        refresh={refresh}
        active={active}
        locked={locked || status.state !== "ready"}
        onConfigure={intent => void submit(intent)}
      />
    )}
  </>;

  return (
    <section className="lc-provider-connections @container grid gap-4 text-sm" aria-label={embedded ? "Cloud connections" : "Coding agents"}>
      <div className="lc-agent-toolbar">
        <h3>{embedded ? entry.label + " in Cloud" : "Coding agents"}</h3>
        {!embedded && <span>{location}</span>}
        {(scopeAvailable || loadInstalledHarnesses) &&
          <button type="button" onClick={reload} disabled={checking || setup.state === "submitting"}>
            <RefreshCw size={14} aria-hidden /> Refresh
          </button>}
      </div>
      {!embedded && <div className="lc-agent-tabs" role="tablist" aria-label="Coding agents" onKeyDown={event => {
        const index = tabs.findIndex(tab => tab.kind === entry.kind);
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
        if (!Object.hasOwn(next, event.key)) return;
        event.preventDefault();
        const at = (next[event.key as keyof typeof next] + tabs.length) % tabs.length;
        const tab = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[at];
        tab?.focus();
        tab?.click();
      }}>
        {tabs.map(item => <button type="button" role="tab" key={item.kind}
          id={`agent-tab-${item.kind}`} aria-controls="agent-settings-panel"
          aria-selected={entry.kind === item.kind} tabIndex={entry.kind === item.kind ? 0 : -1}
          onClick={() => { setAdding(null); setSelection({ kind: "catalog", entry: item }); }}>
          <ProviderIcon providerId={item.icon} />{item.label}
        </button>)}
      </div>}
      {loadInstalledHarnesses && installation.state === "checking" ? (
        <p role="status" className="text-zinc-400">Checking for installed CLIs…</p>
      ) : null}
      {loadInstalledHarnesses && installation.state === "error" ? (
        <p role="alert" className="text-zinc-400">Installed CLIs could not be checked. Refresh to try again.</p>
      ) : null}
      {scopeAvailable && status.state === "loading" ? (
        <p role="status" className="text-zinc-400">Checking connections…</p>
      ) : null}
      {scopeAvailable && status.state === "error" ? (
        <p role="alert" className="text-zinc-400">Connection status could not be refreshed. Try again with Refresh.</p>
      ) : null}
      {setup.state === "submitting" ? <p role="status">Saving connection…</p> : null}
      {setup.state === "saved" ? <p role="status" className="sr-only">Connection saved.</p> : null}
      {setup.state === "unconfirmed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert">Saving was unconfirmed. Retry the same request to recover its result.</p>
          <button
            type="button"
            className="lc-key-action"
            onClick={() => void submit(setup.request)}
          >
            Retry save
          </button>
        </div>
      ) : null}

      <section key={entry.kind} className="lc-agent-panel" {...(embedded ? {} : {
        id: "agent-settings-panel", role: "tabpanel", tabIndex: 0, "aria-labelledby": `agent-tab-${entry.kind}`,
      })}>
        {profile ? active && profile({
          instance: subscription,
          onSaved: showSavedInstance,
          projectAccounts: projectInstances,
          connectKey: connectionId => {
            if (entry.kind === "codex" || entry.kind === "opencode" || entry.kind === "claude")
              void submit({ harness: entry.kind, connectionId });
          },
          locked: locked || checking || (scopeAvailable && status.state !== "ready"),
          actions,
          installationPrompt,
        }) : installationPrompt ?? (local && installed ? (
          <div className="lc-agent-auth">
            <h3>Authentication</h3>
            <div className="lc-agent-method">
              <div className="lc-agent-brand">
                <Terminal size={23} aria-hidden />
                <div><h3>{entry.label} CLI</h3><p>Sign in through the CLI on this computer.</p></div>
              </div>
            </div>
            {actions}
          </div>
        ) : !local && !selectedInstance && !canConnect && !checking ? (
          <div className="lc-agent-empty">
            <ProviderIcon providerId={entry.icon} />
            <h3>{entry.label}</h3>
            <p>Open a connected cloud workspace to manage this agent.</p>
          </div>
        ) : null)}
        {local ? connections : entry.kind !== "gemini" && entry.kind !== "pi" && <>
          {embedded ? connections : (
            <CloudAgentAuthentication harness={entry.kind} locked={locked}>
              {connections}
            </CloudAgentAuthentication>
          )}
          <details className="lc-agent-disclosure">
            <summary>Cloud draft settings</summary>
            <CloudAgentOptions kind={entry.kind} />
          </details>
        </>}
        {active && !local && entry.kind === "opencode" && openCodeAllowance && (
          <details className="lc-agent-disclosure">
            <summary>OpenCode Go allowance</summary>
            <div key={refresh}>{openCodeAllowance}</div>
          </details>
        )}
      </section>
      {local && entry.kind !== "gemini" && entry.kind !== "pi" && workspacePanel?.(entry.kind)}
    </section>
  );
}

function AgentInstallation({ entry, openGuide }: {
  entry: Extract<CatalogEntry, { kind: HarnessInstanceStatus["harness"] }>;
  openGuide: HarnessConnectionSettingsProps["openInstallGuide"];
}) {
  const [failed, setFailed] = useState(false);
  return <div className="lc-agent-empty">
    <ProviderIcon providerId={entry.icon} />
    <h3>{entry.label}</h3>
    <p>Install the CLI on this computer, then select Refresh.</p>
    {openGuide && <button type="button" className="lc-key-action lc-agent-primary" onClick={async () => {
      setFailed(false);
      try { await openGuide(entry.kind); } catch { setFailed(true); }
    }}>
      Installation guide <ArrowUpRight aria-hidden size={15} />
    </button>}
    {failed && <p role="alert">Could not open the guide. Check your default browser and try again.</p>}
  </div>;
}
