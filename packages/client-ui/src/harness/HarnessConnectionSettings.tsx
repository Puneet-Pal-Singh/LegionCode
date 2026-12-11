import { ChevronRight, Cloud, Laptop, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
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
import { ProviderIcon } from "../provider/ProviderIcon.js";

/** The settings operations on the AppServerClient. */
export interface HarnessConnectionSettingsClient {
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
  runtimeSetup?: ReactNode;
}

const harnessCatalog = [
  { kind: "codex", label: harnessLabels.codex, icon: "openai" },
  { kind: "claude", label: harnessLabels.claude, icon: "anthropic" },
  { kind: "opencode", label: harnessLabels.opencode, icon: "opencode" },
  { kind: "gemini", label: "Gemini CLI", icon: "google" },
  { kind: "pi", label: "Pi", icon: "pi" },
] as const;

type CatalogEntry = (typeof harnessCatalog)[number];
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
  runtimeSetup,
}: HarnessConnectionSettingsProps & { active: boolean }) {
  const [status, setStatus] = useState<StatusRead>({ state: "loading", instances: [] });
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

  function reload() {
    setStatus((previous) => ({ ...previous, state: "loading" }));
    setRefresh((value) => value + 1);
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
      setSetup({ state: "saved" });
      setStatus((previous) => ({
        ...previous,
        instances: [...previous.instances.filter((item) => item.instanceId !== instance.instanceId), instance],
      }));
      setSelection({ kind: "instance", id: instance.instanceId });
      reload();
    } catch {
      if (generation.current === submittedGeneration)
        setSetup({ state: "unconfirmed", request });
    } finally {
      if (generation.current === submittedGeneration) inFlight.current = false;
    }
  }

  const locked = setup.state === "submitting" || setup.state === "unconfirmed";
  const selectedInstance = selection?.kind === "instance"
    ? status.instances.find((instance) => instance.instanceId === selection.id)
    : selection === null ? status.instances[0] : undefined;
  const entry = selectedInstance
    ? harnessCatalog.find((item) => item.kind === selectedInstance.harness) ?? harnessCatalog[0]
    : selection?.kind === "catalog" ? selection.entry : harnessCatalog[0];
  const selectedHarness: HarnessKind | null =
    entry.kind === "gemini" || entry.kind === "pi" ? null : entry.kind;
  const scopeAvailable = Boolean(client && scope);
  const location = placement === "local" ? "This computer" : "Cloud workspace";
  const LocationIcon = placement === "local" ? Laptop : Cloud;

  return (
    <section className="grid gap-4 text-sm" aria-label="Harness connections">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-zinc-400">Set up and manage coding harnesses.</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border ui-muted-divider px-2.5 py-1 text-xs text-zinc-300">
            <LocationIcon size={13} aria-hidden="true" />
            {location}
          </span>
          {scopeAvailable ? (
            <button
              type="button"
              className={`${harnessControlClass} inline-flex items-center gap-1.5`}
              onClick={reload}
              disabled={status.state === "loading" || setup.state === "submitting"}
            >
              <RefreshCw size={13} aria-hidden="true" />
              Refresh status
            </button>
          ) : null}
        </div>
      </header>
      {scopeAvailable && status.state === "loading" ? (
        <p role="status" className="text-zinc-400">Checking connections…</p>
      ) : null}
      {scopeAvailable && status.state === "error" ? (
        <p role="alert" className="text-zinc-400">Connection status could not be refreshed. Try again with Refresh status.</p>
      ) : null}
      {setup.state === "submitting" ? <p role="status">Saving connection…</p> : null}
      {setup.state === "saved" ? <p role="status">Connection saved.</p> : null}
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

      <div className="grid overflow-hidden rounded-xl border ui-muted-divider bg-[var(--lc-color-surface)] lg:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
        <nav aria-label="Choose a connection" className="min-w-0 border-b ui-muted-divider bg-[var(--lc-color-surface-elevated)] lg:border-r lg:border-b-0">
          {status.instances.length > 0 ? (
            <>
              <h3 className="px-4 pt-4 pb-2 text-xs font-medium text-zinc-400">Saved connections</h3>
              {status.instances.map((instance) => {
                const catalog = harnessCatalog.find((item) => item.kind === instance.harness);
                return (
                  <ConnectionRow
                    key={instance.instanceId}
                    label={harnessLabels[instance.harness]}
                    icon={catalog?.icon ?? "harness"}
                    detail={instance.accountLabel ?? healthLabels[instance.state]}
                    current={instance.instanceId === selectedInstance?.instanceId}
                    onSelect={() => setSelection({ kind: "instance", id: instance.instanceId })}
                  />
                );
              })}
            </>
          ) : null}
          <h3 className="px-4 pt-4 pb-2 text-xs font-medium text-zinc-400">Harnesses</h3>
          {harnessCatalog.map((item) => (
            <ConnectionRow
              key={item.kind}
              label={item.label}
              icon={item.icon}
              current={!selectedInstance && item.kind === entry.kind}
              onSelect={() => setSelection({ kind: "catalog", entry: item })}
            />
          ))}
        </nav>

        <section aria-label={`${entry.label} connection`} className="min-w-0">
          <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <h3 className="flex items-center gap-2 text-base font-semibold">
              <ProviderIcon providerId={entry.icon} />
              {entry.label}
            </h3>
            {selectedInstance ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border ui-muted-divider px-2 py-1 text-xs text-zinc-300">
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${selectedInstance.state === "ready" ? "bg-emerald-400" : "bg-zinc-400"}`}
                />
                {healthLabels[selectedInstance.state]}
              </span>
            ) : null}
          </header>

          {selectedInstance && client ? (
            <HarnessConnectionDetails
              key={selectedInstance.instanceId}
              instance={selectedInstance}
              client={client}
              locked={!active || locked || status.state !== "ready"}
              onReconnect={() => {
                if (selectedInstance.connectionId !== null)
                  void submit({
                    instanceId: selectedInstance.instanceId,
                    harness: selectedInstance.harness,
                    connectionId: selectedInstance.connectionId,
                  });
              }}
            />
          ) : (
            <div className="grid gap-4 border-t ui-muted-divider px-5 py-4">
              {entry.kind === "codex" ? runtimeSetup : null}
              {!selectedHarness ? (
                <p className="text-zinc-400">
                  {entry.label} connections are unavailable in this build.
                </p>
              ) : scope && client && loadConnections ? (
                <HarnessConnectionSetup
                  key={selectedHarness}
                  harness={selectedHarness}
                  scope={scope}
                  placement={placement}
                  loadConnections={loadConnections}
                  refresh={refresh}
                  active={active}
                  locked={locked}
                  onConfigure={(choice) => void submit(choice)}
                />
              ) : (
                <p className="text-zinc-400">
                  {scopeAvailable
                    ? "Adding a connection is unavailable in this environment."
                    : "Open an initialized workspace to view saved connections."}
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}

function ConnectionRow({
  label,
  icon,
  detail,
  current,
  onSelect,
}: {
  label: string;
  icon: string;
  detail?: string;
  current: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current ? "true" : undefined}
      className="flex w-full items-center gap-2 border-l-2 border-transparent px-3 py-2.5 text-left hover:bg-white/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--lc-color-accent)] aria-[current=true]:border-l-[var(--lc-color-accent)] aria-[current=true]:bg-white/5"
      onClick={onSelect}
    >
      <ProviderIcon providerId={icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        {detail ? <span className="block truncate text-xs text-zinc-400">{detail}</span> : null}
      </span>
      {current ? <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-zinc-400" /> : null}
    </button>
  );
}
