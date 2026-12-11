import { ChevronDown, RefreshCw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { CloudAgentDraft, type DraftTarget } from "./CloudAgentDraft.js";
import {
  HarnessConnectionSetup,
  harnessControlClass,
  harnessLabels,
  type HarnessConnectionLoader,
  type HarnessConnectionPlacement,
} from "./HarnessConnectionSetup.js";

/** The settings operations on the AppServerClient. */
export interface HarnessConnectionSettingsClient {
  generateHarnessText?(params: HarnessGenerateRequest): Promise<HarnessGenerateResponse>;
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

const healthLabels: Record<HarnessInstanceStatus["state"], string> = {
  ready: "Ready",
  offline: "Offline",
  connecting: "Connecting",
  reauthentication_required: "Sign-in required",
  unavailable: "Unavailable",
};

function matchesScope(
  scope: HarnessStatusRequest,
  candidate: HarnessStatusRequest,
) {
  return (
    scope.workspaceId === candidate.workspaceId &&
    scope.environmentId === candidate.environmentId
  );
}

export function HarnessConnectionSettings({
  client,
  scope,
  placement,
  active = true,
  loadConnections,
  runtimeSetup,
}: HarnessConnectionSettingsProps) {
  const title = useId();
  return (
    <section aria-labelledby={title} className="grid gap-4 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={title} className="text-base font-semibold">Agent connections</h3>
        <span className="rounded-full border ui-muted-divider px-2.5 py-1 text-xs text-zinc-400">
          {placement === "local" ? "This computer" : "Cloud workspace"}
        </span>
      </header>
      {placement === "local" && (
        <p className="text-zinc-400">
          Open a new tab in the project sidebar and choose a local agent. Codex, Claude Code, OpenCode and
          Antigravity use their installed CLIs and sign-in on this computer.
        </p>
      )}
      {runtimeSetup}
      {client && scope ? (
        <ScopedSettings
          key={JSON.stringify([
            scope.workspaceId,
            scope.environmentId,
            placement,
          ])}
          client={client}
          scope={scope}
          placement={placement}
          active={active}
          loadConnections={loadConnections}
        />
      ) : (
        <p role="status">
          Open a workspace in an initialized environment to manage agent
          connections.
        </p>
      )}
    </section>
  );
}

interface ScopedProps extends Omit<
  HarnessConnectionSettingsProps,
  "client" | "scope"
> {
  client: HarnessConnectionSettingsClient;
  active: boolean;
  scope: HarnessStatusRequest;
}

type StatusRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; instances: readonly HarnessInstanceStatus[] };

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
}: ScopedProps) {
  const [status, setStatus] = useState<StatusRead>({ state: "loading" });
  const [setup, setSetup] = useState<SetupState>({ state: "idle" });
  const [draft, setDraft] = useState<DraftTarget | null>(null);
  const [created, setCreated] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const command = useRef<HarnessSetupRequest | null>(null);
  const inFlight = useRef(false);
  const { workspaceId, environmentId } = scope;

  useLayoutEffect(() => {
    setStatus({ state: "loading" });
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
    if (!active) return;
    let current = true;
    const readGeneration = generation.current;
    setStatus({ state: "loading" });
    const currentScope = { workspaceId, environmentId };
    async function readStatus() {
      try {
        const { instances } = await client.getHarnessStatus(currentScope);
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
          setStatus({ state: "error" });
      }
    }

    void readStatus();
    return () => {
      current = false;
    };
  }, [client, workspaceId, environmentId, refresh, active]);

  function reload() {
    setStatus({ state: "loading" });
    setRefresh((value) => value + 1);
  }

  async function submit(
    intent: Pick<
      HarnessSetupRequest,
      "harness" | "connectionId" | "instanceId"
    >,
  ) {
    if (!active || inFlight.current) return;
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
      if (request.instanceId === undefined) setCreated((value) => value + 1);
      setSetup({ state: "saved" });
      reload();
    } catch {
      if (generation.current === submittedGeneration)
        setSetup({ state: "unconfirmed", request });
    } finally {
      if (generation.current === submittedGeneration) inFlight.current = false;
    }
  }

  if (draft && client.generateHarnessText && placement === "cloud") {
    return <CloudAgentDraft target={draft} generate={client.generateHarnessText} onClose={() => setDraft(null)} />;
  }
  const locked = setup.state === "submitting" || setup.state === "unconfirmed";
  return (
    <>
      <button
        type="button"
        className={`${harnessControlClass} justify-self-start`}
        onClick={reload}
        disabled={status.state === "loading" || setup.state === "submitting"}
      >
        <RefreshCw size={13} aria-hidden="true" className="mr-1 inline" />
        Refresh status
      </button>
      {status.state === "loading" ? (
        <p role="status">Loading agent connections…</p>
      ) : null}
      {status.state === "error" ? (
        <p role="alert">
          Agent status could not be loaded. Refresh to try again.
        </p>
      ) : null}
      {status.state === "ready" && status.instances.length === 0 ? (
        <p>No agent configurations for this workspace.</p>
      ) : null}
      {status.state === "ready"
        ? status.instances.map((instance) => (
            <details key={instance.instanceId} className="group overflow-hidden rounded-lg border ui-muted-divider">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                <span className="min-w-0">
                  <span className="block font-medium">{harnessLabels[instance.harness]}</span>
                  {instance.accountLabel ? <span className="block truncate text-xs text-zinc-400">{instance.accountLabel}</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-zinc-400">
                  {placement === "cloud" && instance.state === "unavailable" && instance.accountLabel
                    ? "Saved" : healthLabels[instance.state]}
                  <ChevronDown size={16} aria-hidden="true" className="group-open:rotate-180" />
                </span>
              </summary>
              <div className="grid gap-3 border-t ui-muted-divider px-4 py-3">
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  <dt>Runtime version</dt>
                  <dd>{instance.runtimeVersion ?? "Unknown"}</dd>
                  {instance.protocolVersion ? (
                    <>
                      <dt>Protocol version</dt>
                      <dd>{instance.protocolVersion}</dd>
                    </>
                  ) : null}
                  <dt>Last status report</dt>
                  <dd>
                    <time dateTime={instance.observedAt}>
                      {new Date(instance.observedAt).toLocaleString()}
                    </time>
                  </dd>
                  <dt>Account quota</dt>
                  <dd>
                    <AccountQuota quota={instance.usage?.quota} />
                  </dd>
                </dl>
                {instance.reason ? <p>{instance.reason}</p> : null}
                {active &&
                !locked &&
                client.getHarnessModels &&
                instance.connectionId !== null ? (
                  <HarnessModelCheck
                    key={instance.connectionId}
                    onDraft={placement === "cloud" && client.generateHarnessText && instance.accountLabel &&
                      instance.state !== "reauthentication_required" ? setDraft : undefined}
                    client={client}
                    scope={{
                      workspaceId,
                      environmentId,
                      instanceId: instance.instanceId,
                      connectionId: instance.connectionId,
                    }}
                    label={
                      instance.accountLabel
                        ? `${harnessLabels[instance.harness]} for ${instance.accountLabel}`
                        : harnessLabels[instance.harness]
                    }
                  />
                ) : null}
                {instance.connectionId !== null && instance.state !== "ready" && (placement === "local" || instance.state === "reauthentication_required") ? (
                  <button
                    type="button"
                    className={`${harnessControlClass} justify-self-start`}
                    aria-label={`Reconnect ${harnessLabels[instance.harness]} configuration${instance.accountLabel ? ` for ${instance.accountLabel}` : ""}`}
                    disabled={locked || instance.state === "connecting"}
                    onClick={() => {
                      if (instance.connectionId !== null)
                        void submit({
                          instanceId: instance.instanceId,
                          harness: instance.harness,
                          connectionId: instance.connectionId,
                        });
                    }}
                  >
                    Reconnect configuration
                  </button>
                ) : null}
              </div>
            </details>
          ))
        : null}
      {loadConnections ? (
        <HarnessConnectionSetup
          scope={scope}
          placement={placement}
          loadConnections={loadConnections}
          refresh={refresh}
          active={active}
          created={created}
          locked={locked}
          onConfigure={(choice) => void submit(choice)}
        />
      ) : placement === "cloud" ? (
        <p className="text-zinc-400">Adding a saved agent connection is unavailable in this environment.</p>
      ) : null}
      {setup.state === "submitting" ? (
        <p role="status">Saving configuration…</p>
      ) : null}
      {setup.state === "saved" ? (
        <p role="status">Configuration saved.</p>
      ) : null}
      {setup.state === "unconfirmed" ? (
        <div className="grid gap-2">
          <p role="alert">
            The configuration change was unconfirmed. Retry the same request to
            recover its result.
          </p>
          <button
            type="button"
            className={`${harnessControlClass} justify-self-start`}
            onClick={() => void submit(setup.request)}
          >
            Retry configuration request
          </button>
        </div>
      ) : null}
    </>
  );
}

type ModelCheck =
  | { state: "idle" | "loading" | "error" }
  | {
      state: "reported";
      message: string;
      observedAt: string;
      models: HarnessModelsResponse["models"];
    };

function HarnessModelCheck({
  client,
  onDraft,
  scope: { workspaceId, environmentId, instanceId, connectionId },
  label,
}: {
  client: HarnessConnectionSettingsClient;
  scope: HarnessModelsRequest;
  onDraft?: (target: DraftTarget) => void;
  label: string;
}) {
  const [check, setCheck] = useState<ModelCheck>({ state: "idle" });
  const pending = useRef<symbol | null>(null);

  useLayoutEffect(() => {
    setCheck({ state: "idle" });
    return () => {
      pending.current = null;
    };
  }, [client, workspaceId, environmentId, instanceId, connectionId]);

  async function checkModels() {
    if (!client.getHarnessModels || pending.current !== null) return;
    const request = { workspaceId, environmentId, instanceId, connectionId };
    const token = Symbol();
    pending.current = token;
    setCheck({ state: "loading" });
    try {
      const result = await client.getHarnessModels(request);
      if (
        !matchesScope(request, result) ||
        result.instanceId !== instanceId ||
        result.connectionId !== connectionId
      ) {
        throw new Error("Mismatched harness model catalog");
      }
      if (pending.current !== token) return;
      const count = result.models.length;
      setCheck({
        state: "reported",
        message:
          result.availability === "unavailable"
            ? result.reason || "Model catalog unavailable."
            : `${count} ${count === 1 ? "model" : "models"} reported.`,
        observedAt: result.observedAt,
        models: result.availability === "available" ? result.models : [],
      });
    } catch {
      if (pending.current === token) setCheck({ state: "error" });
    } finally {
      if (pending.current === token) pending.current = null;
    }
  }

  return (
    <>
      <button
        type="button"
        className={`${harnessControlClass} justify-self-start`}
        aria-label={`Check models for ${label}`}
        disabled={check.state === "loading"}
        onClick={() => void checkModels()}
      >
        Check models
      </button>
      {check.state === "loading" ? <p role="status">Checking models…</p> : null}
      {check.state === "error" ? (
        <p role="alert">Model check failed. Use Check models to try again.</p>
      ) : null}
      {check.state === "reported" ? (
        <div className="grid gap-2">
          <p role="status" className="text-zinc-400">
            {check.message} Last checked{" "}
            <time dateTime={check.observedAt}>
              {new Date(check.observedAt).toLocaleString()}
            </time>.
          </p>
          {onDraft && check.models.length > 0 && (
            <button type="button" className={harnessControlClass + " justify-self-start"}
              onClick={() => onDraft({ label, models: check.models, scope: { workspaceId, environmentId, instanceId, connectionId } })}>
              Start cloud draft
            </button>
          )}
          {check.models.length > 0 ? (
            <ul aria-label={`Models for ${label}`} className="max-h-48 divide-y divide-zinc-800 overflow-auto rounded-md border ui-muted-divider">
              {check.models.map((model) => (
                <li key={model.id} className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-2">
                  <span>{model.label}</span>
                  <code className="break-all text-xs text-zinc-400">{model.id}</code>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function AccountQuota({
  quota,
}: {
  quota: NonNullable<HarnessInstanceStatus["usage"]>["quota"] | undefined;
}) {
  const checkedAt = quota?.checkedAt;

  return (
    <>
      {quota?.windows?.length ? (
        <ul className="space-y-1">
          {quota.windows.map((window, index) => (
            <li key={index}>
              {window.label ?? "Quota window"}
              {": "}
              {window.remaining !== null
                ? `${window.remaining}${window.limit !== null ? ` of ${window.limit}` : ""} ${window.unit ?? ""} remaining`
                : window.utilizationPercent !== null
                  ? `${window.utilizationPercent}% used`
                  : "Unknown"}
              {quota.state === "stale" ? " (stale)" : ""}
              {window.resetsAt ? (
                <>
                  {" "}
                  · Resets{" "}
                  <time dateTime={window.resetsAt}>
                    {new Date(window.resetsAt).toLocaleString()}
                  </time>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{quota?.state === "stale" ? "Unknown (stale)" : "Unknown"}</p>
      )}
      <p className="mt-1 text-[var(--lc-color-text-secondary)]">
        Last checked{" "}
        {checkedAt ? (
          <time dateTime={checkedAt}>
            {new Date(checkedAt).toLocaleString()}
          </time>
        ) : (
          "Not reported"
        )}
      </p>
    </>
  );
}
