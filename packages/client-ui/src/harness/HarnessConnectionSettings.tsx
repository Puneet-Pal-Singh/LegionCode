import { Cloud, Laptop, Plus, RefreshCw, Terminal, UserRound } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
  HarnessGenerateRequest,
  HarnessGenerateResponse,
  HarnessInstanceStatus,
  HarnessModelsRequest,
  HarnessModelsResponse,
  HarnessSetupRequest,
  HarnessSetupResponse,
  HarnessStatusRequest,
  HarnessStatusResponse,
} from "@repo/platform-protocol";
import {
  harnessControlClass,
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
import { CloudAgentSession } from "./CloudAgentProvider.js";
import type { DraftTarget } from "./CloudAgentDraft.js";
import { AddProviderConnectionDialog } from "./AddProviderConnectionDialog.js";
import { harnessCatalog, type CatalogEntry } from "./providerConnectionCatalog.js";
import type { LocalCodexConnection } from "./LocalCodexConnection.js";
import { SettingsSwitch } from "../settings/Switch.js";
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
  loadInstalledHarnesses?: () => Promise<readonly CatalogEntry["kind"][]>;
  localProfiles?: Partial<Record<CatalogEntry["kind"], {
    label?: string; status?: string; version?: string | null; enabled?: boolean;
    toggle?: () => void; details: (instanceId?: string) => ReactNode;
  }>>;
  onRefreshProfiles?: () => void;
  localCodex?: LocalCodexConnection;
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
  loadInstalledHarnesses,
  localProfiles, onRefreshProfiles,
  localCodex, localActions,
}: HarnessConnectionSettingsProps & { active: boolean }) {
  const [status, setStatus] = useState<StatusRead>({ state: "loading", instances: [] });
  const [installation, setInstallation] = useState<{
    state: "checking" | "found" | "error";
    kinds: readonly CatalogEntry["kind"][];
  }>({ state: "checking", kinds: [] });
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [adding, setAdding] = useState<CatalogEntry | "choose" | null>(null);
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
    onRefreshProfiles?.();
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
  const agents = harnessCatalog.filter(item => item.kind !== "gemini" && item.kind !== "pi");
  const chosen = selection?.kind === "instance"
    ? status.instances.find(item => item.instanceId === selection.id)
    : undefined;
  const first = status.instances[0]?.harness ?? (local ? "codex" : undefined);
  const entry = selection?.kind === "catalog" ? selection.entry
    : agents.find(item => item.kind === (chosen?.harness ?? first)) ?? harnessCatalog[0];
  const instances = status.instances.filter(item => item.harness === entry.kind);
  const selectedInstance = chosen ?? instances[0];
  const isLocalCodexSubscription = selectedInstance?.harness === "codex" &&
    selectedInstance.connectionId === localCodex?.connectionId;
  const profile = local && (!selectedInstance || isLocalCodexSubscription || entry.kind === "opencode")
    ? localProfiles?.[entry.kind] : undefined;
  const installed = installation.kinds.includes(entry.kind);
  const scopeAvailable = Boolean(client && scope);
  const location = local ? "This computer" : "Cloud workspace";
  const LocationIcon = local ? Laptop : Cloud;
  const supported = entry.kind !== "gemini" && entry.kind !== "pi";
  const canConnect = supported && Boolean(local ? entry.kind === "codex" && localCodex : scopeAvailable && loadConnections);
  const checking = (scopeAvailable && status.state === "loading") ||
    (Boolean(loadInstalledHarnesses) && installation.state === "checking");
  const tabs = supported ? agents : [...agents, entry];

  return (
    <section className="lc-provider-connections @container grid gap-4 text-sm" aria-label="Coding agents">
      <div className="lc-agent-toolbar">
        <span><LocationIcon size={16} aria-hidden />{location}</span>
        {(scopeAvailable || loadInstalledHarnesses) &&
          <button type="button" onClick={reload} disabled={checking || setup.state === "submitting"}>
            <RefreshCw size={14} aria-hidden /> Refresh status
          </button>}
        <button type="button" className="lc-key-action" onClick={() => setAdding("choose")} disabled={locked}>
          <Plus size={15} aria-hidden /> Connect agent
        </button>
      </div>
      <div className="lc-agent-tabs" role="tablist" aria-label="Coding agents" onKeyDown={event => {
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
          onClick={() => setSelection({ kind: "catalog", entry: item })}>
          <ProviderIcon providerId={item.icon} />{item.label}
        </button>)}
      </div>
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
        <p role="alert" className="text-zinc-400">Connection status could not be refreshed. Try again with Refresh status.</p>
      ) : null}
      {setup.state === "submitting" ? <p role="status">Saving connection…</p> : null}
      {setup.state === "saved" ? <p role="status" className="sr-only">Connection saved.</p> : null}
      {setup.state === "unconfirmed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert">Saving was unconfirmed. Retry the same request to recover its result.</p>
          <button
            type="button"
            className={harnessControlClass}
            onClick={() => void submit(setup.request)}
          >
            Retry save
          </button>
        </div>
      ) : null}

      <section key={entry.kind} id="agent-settings-panel" role="tabpanel" tabIndex={0}
        aria-labelledby={`agent-tab-${entry.kind}`} className="lc-agent-panel">
        <h3 className="lc-agent-title">Connection</h3>
        <div className="lc-agent-options">
          <div className="lc-agent-option">
            {local ? <Terminal size={20} aria-hidden /> : <Cloud size={20} aria-hidden />}
            <span>
              <strong>{local ? "Local CLI" : "Cloud workspace"}</strong>
              <small>{local ? installed ? `${profile?.label ?? entry.label} installed${profile?.version ? " · v" + profile.version : ""}`
                : installation.state === "found" ? "CLI not detected. Install it and refresh."
                  : installation.state === "checking" ? "Checking installation…" : "Installation status unavailable"
                : selectedInstance ? selectedInstance.accountLabel ?? healthLabels[selectedInstance.state]
                  : checking ? "Checking accounts…" : status.state === "ready" ? "No saved connection" : "Account status unavailable"}</small>
            </span>
            {profile?.toggle && <SettingsSwitch label={`Enable ${entry.label}`}
              checked={profile.enabled !== false} onCheckedChange={profile.toggle} />}
          </div>
          {canConnect && !isLocalCodexSubscription && <button type="button" className="lc-agent-option"
            disabled={locked} onClick={() => setAdding(entry)}>
            <UserRound size={20} aria-hidden />
            <span><strong>{selectedInstance ? "Add connection" : `Connect ${entry.label}`}</strong>
              <small>{local ? "Use your ChatGPT subscription in this project" : "Choose a saved workspace account"}</small>
            </span>
            <Plus size={16} aria-hidden />
          </button>}
          {isLocalCodexSubscription && <div className="lc-agent-option">
            <UserRound size={20} aria-hidden /><span><strong>ChatGPT subscription</strong>
              <small>{profile?.status ?? "Saved for this project"}</small></span>
          </div>}
        </div>
        {instances.length > 1 && <label className="lc-agent-method">Connection
          <select className="lc-key-action" value={selectedInstance?.instanceId}
            onChange={event => setSelection({kind: "instance", id: event.target.value})}>
            {instances.map((item, index) => <option value={item.instanceId} key={item.instanceId}>
              {item.accountLabel ?? `Connection ${index+1}`} · {healthLabels[item.state]}
            </option>)}
          </select>
        </label>}
        {local && entry.kind !== "gemini" && entry.kind !== "pi" && localActions?.(entry.kind, installed)}
        {profile?.details(isLocalCodexSubscription ? selectedInstance?.instanceId : undefined)}
        {selectedInstance && client && !isLocalCodexSubscription ? (
          <HarnessConnectionDetails
            key={selectedInstance.instanceId}
            instance={selectedInstance}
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
        ) : null}
        {!local && !selectedInstance && !canConnect && !checking &&
          <p className="lc-settings-note">Open a connected cloud workspace to manage supported agents.</p>}
      </section>
      {adding && active ? (
        <AddProviderConnectionDialog
          initialAgent={adding === "choose" ? undefined : adding}
          location={location}
          placement={placement}
          localCodex={localCodex}
          onLocalSaved={showSavedInstance}
          installed={installation.kinds}
          scope={scope}
          loadConnections={loadConnections}
          refresh={refresh}
          locked={locked}
          submitting={setup.state === "submitting"}
          unconfirmed={setup.state === "unconfirmed"}
          onClose={() => setAdding(null)}
          onOpenDetails={(chosen) => {
            setSelection({ kind: "catalog", entry: chosen });
            setAdding(null);
          }}
          onSave={(intent) => void submit(intent)}
        />
      ) : null}
    </section>
  );
}
