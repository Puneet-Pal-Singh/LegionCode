import { ChevronRight, Cloud, Laptop, Plus, RefreshCw } from "lucide-react";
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
  localCodex,
}: HarnessConnectionSettingsProps & { active: boolean }) {
  const [status, setStatus] = useState<StatusRead>({ state: "loading", instances: [] });
  const [installation, setInstallation] = useState<{
    state: "checking" | "found" | "error";
    kinds: readonly CatalogEntry["kind"][];
  }>({ state: "checking", kinds: [] });
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [adding, setAdding] = useState(false);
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
      setAdding(false);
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
  const isLocalRow = (item: HarnessInstanceStatus) => item.harness === "codex" && item.connectionId === localCodex?.connectionId;
  const locked = setup.state === "submitting" || setup.state === "unconfirmed";
  const savedInstances = placement === "local"
    ? status.instances.filter((instance) => installation.kinds.includes(instance.harness))
    : status.instances;
  const installed = harnessCatalog.filter((item) =>
    placement === "local" &&
    installation.kinds.includes(item.kind) &&
    !savedInstances.some((instance) => instance.harness === item.kind),
  );
  const selectedInstance = selection?.kind === "instance"
    ? savedInstances.find((instance) => instance.instanceId === selection.id)
    : selection === null ? savedInstances[0] : undefined;
  const entry = selectedInstance
    ? harnessCatalog.find((item) => item.kind === selectedInstance.harness)
    : selection?.kind === "catalog" ? selection.entry : installed[0];
  const isLocalCodexSubscription = selectedInstance?.harness === "codex" &&
    selectedInstance.connectionId === localCodex?.connectionId;
  const profile = entry && (!selectedInstance || isLocalCodexSubscription || entry.kind === "opencode") ? localProfiles?.[entry.kind] : undefined;
  const showRuntimeSetup = Boolean(profile);
  const scopeAvailable = Boolean(client && scope);
  const location = placement === "local" ? "This computer" : "Cloud workspace";
  const LocationIcon = placement === "local" ? Laptop : Cloud;

  return (
    <section className="lc-provider-connections @container grid gap-4 text-sm" aria-label="Coding agents">
      <div className="lc-connection-heading">
        <div><h3>Agent connections</h3>
          <p>{placement === "local"
            ? "Use an installed CLI or ACP agent with its own sign-in and models."
            : "Connect a coding agent to this workspace using its own account or subscription."}</p>
        </div>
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

      <div className="grid ui-surface-section overflow-hidden @[35rem]:grid-cols-[minmax(10.5rem,0.8fr)_minmax(0,2fr)]">
        <nav aria-label="Choose a connection" className="min-w-0 bg-white/[0.018] border-b ui-muted-divider @[35rem]:border-r @[35rem]:border-b-0">
          <div className="flex min-h-12 items-center justify-between gap-2 border-b ui-muted-divider px-3.5">
            <span className="inline-flex min-w-0 items-center gap-2 text-sm text-zinc-400">
              <LocationIcon size={14} aria-hidden="true" className="shrink-0" />
              {location}
            </span>
            {scopeAvailable || loadInstalledHarnesses ? (
              <button
                type="button"
                className="rounded-md p-1.5 text-zinc-400 hover:bg-white/5 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-white/80 disabled:opacity-50"
                onClick={reload}
                aria-label="Refresh status"
                title="Refresh status"
                disabled={(scopeAvailable && status.state === "loading") ||
                  (Boolean(loadInstalledHarnesses) && installation.state === "checking") ||
                  setup.state === "submitting"}
              >
                <RefreshCw size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {savedInstances.map((instance) => {
                const catalog = harnessCatalog.find((item) => item.kind === instance.harness);
                return (
                  <ConnectionRow
                    key={instance.instanceId}
                    label={isLocalRow(instance) ? localProfiles?.[instance.harness]?.label ?? harnessLabels[instance.harness] : harnessLabels[instance.harness]}
                    profile={isLocalRow(instance) ? localProfiles?.[instance.harness] : undefined}
                    icon={catalog?.icon ?? "harness"}
                    detail={instance.connectionId === localCodex?.connectionId
                      ? "ChatGPT subscription"
                      : instance.accountLabel ?? healthLabels[instance.state]}
                    current={instance.instanceId === selectedInstance?.instanceId}
                    onSelect={() => setSelection({ kind: "instance", id: instance.instanceId })}
                  />
                );
              })}
          {installed.map((item) => (
            <ConnectionRow
              key={item.kind}
              label={localProfiles?.[item.kind]?.label ?? item.label}
              profile={localProfiles?.[item.kind]}
              icon={item.icon}
              detail="CLI installed"
              current={!selectedInstance && item.kind === entry?.kind}
              onSelect={() => setSelection({ kind: "catalog", entry: item })}
            />
          ))}
          <button
            type="button"
            className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-zinc-300 hover:bg-white/5 hover:text-zinc-100 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white/80"
            onClick={() => setAdding(true)}
            disabled={locked}
          >
            <Plus size={16} aria-hidden="true" />
            Connect agent
          </button>
        </nav>

        <section key={entry?.kind} aria-label={entry ? `${entry.label} connection` : "Connection details"} className="min-w-0 max-h-[min(74vh,48rem)] overflow-y-auto overscroll-contain">
          {entry ? (
            <>
              <header className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b ui-muted-divider px-4 py-3 sm:px-6">
                <h3 className="flex items-center gap-2 text-base font-semibold">
                  <ProviderIcon providerId={entry.icon} />
                  {profile?.label ?? entry.label}
                </h3>
                {profile?.version && <span className="font-mono text-sm text-zinc-400">v{profile.version}</span>}
                {selectedInstance && !profile ? (
                  <span className="inline-flex items-center gap-1.5 text-sm text-zinc-400">
                    <span
                      aria-hidden="true"
                      className={`size-1.5 rounded-full ${selectedInstance.state === "ready" ? "bg-zinc-200" : "bg-zinc-500"}`}
                    />
                    {isLocalCodexSubscription || (placement === "cloud" && selectedInstance.accountLabel &&
                      selectedInstance.state === "unavailable") ? "Saved" : healthLabels[selectedInstance.state]}
                  </span>
                ) : null}
              </header>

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
              ) : !showRuntimeSetup ? (
                <p className="border-t ui-muted-divider px-5 py-4 text-zinc-400">
                  {placement === "local" && installation.kinds.includes(entry.kind)
                    ? "The CLI is installed. Account and model settings are managed in the CLI."
                    : "A saved connection is required for account and runtime details."}
                </p>
              ) : null}
            </>
          ) : (
            <p className="px-5 py-4 text-zinc-400">
              {placement === "local"
                ? installation.state === "found"
                ? "No supported CLI detected."
                : "Installed coding CLIs will appear here."
                : "Choose Connect agent to see available agents and sign-in methods."}
            </p>
          )}
        </section>
      </div>
      {adding && active ? (
        <AddProviderConnectionDialog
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
          onClose={() => setAdding(false)}
          onOpenDetails={(chosen) => {
            setSelection({ kind: "catalog", entry: chosen });
            setAdding(false);
          }}
          onSave={(intent) => void submit(intent)}
        />
      ) : null}
    </section>
  );
}

function ConnectionRow({
  label,
  icon,
  detail,
  profile, current,
  onSelect,
}: {
  label: string;
  icon: string;
  detail?: string;
  profile?: {status?: string; enabled?: boolean; toggle?: () => void; version?: string | null};
  current: boolean;
  onSelect: () => void;
}) {
  return (
    <div className="flex items-center border-b ui-muted-divider has-[button[aria-current=true]]:bg-white/[0.06]">
    <button
      type="button"
      aria-current={current ? "true" : undefined}
      className="flex min-w-0 flex-1 items-center gap-2 px-3.5 py-3 text-left hover:bg-white/5 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-white/80"
      onClick={onSelect}
    >
      <ProviderIcon providerId={icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label} {profile?.version && <small className="font-mono font-normal text-zinc-400">v{profile.version}</small>}</span>
        {detail ? <span className="block truncate text-sm text-zinc-400">{profile?.enabled === false ? "Disabled" : profile?.status ?? detail}</span> : null}
      </span>
      {current && !profile?.toggle ? <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-zinc-400" /> : null}
    </button>
    {profile?.toggle && <button type="button" role="switch" aria-label={`Enable ${label}`} aria-checked={profile.enabled}
      className="lp-switch mr-3" onClick={profile.toggle} />}
    </div>
  );
}
