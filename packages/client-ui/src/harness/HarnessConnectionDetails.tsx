import { useLayoutEffect, useRef, useState } from "react";
import type {
  HarnessInstanceStatus,
  HarnessModelsRequest,
  HarnessModelsResponse,
  HarnessStatusRequest,
} from "@repo/platform-protocol";
import type { DraftTarget } from "./CloudAgentDraft.js";
import type { HarnessConnectionSettingsClient } from "./HarnessConnectionSettings.js";
import { harnessControlClass, harnessLabels } from "./HarnessConnectionSetup.js";

export const healthLabels: Record<HarnessInstanceStatus["state"], string> = {
  ready: "Ready",
  offline: "Offline",
  connecting: "Connecting",
  reauthentication_required: "Sign-in required",
  unavailable: "Unavailable",
};

export function matchesScope(
  scope: HarnessStatusRequest,
  candidate: HarnessStatusRequest,
) {
  return (
    scope.workspaceId === candidate.workspaceId &&
    scope.environmentId === candidate.environmentId
  );
}

export async function loadHarnessModels(client: HarnessConnectionSettingsClient, request: HarnessModelsRequest) {
  if (!client.getHarnessModels) throw new Error("Model discovery unavailable");
  const result = await client.getHarnessModels(request);
  if (!matchesScope(request, result) || result.instanceId !== request.instanceId ||
      result.connectionId !== request.connectionId) throw new Error("Mismatched harness model catalog");
  return result;
}

const groupClass = "grid gap-2 border-t ui-muted-divider px-5 py-4";

export function HarnessConnectionDetails({
  instance,
  client,
  locked,
  location,
  onDraft,
  onReconnect,
}: {
  instance: HarnessInstanceStatus;
  client: HarnessConnectionSettingsClient;
  locked: boolean;
  location: string;
  onDraft?: (target: DraftTarget) => void;
  onReconnect: () => void;
}) {
  const { instanceId, connectionId, workspaceId, environmentId } = instance;
  const label = harnessLabels[instance.harness];
  return (
    <>
      <section className={groupClass}>
        <h4 className="font-medium">Status</h4>
        <p className="text-zinc-400">{instance.reason ?? healthLabels[instance.state]}</p>
        <p className="text-sm text-zinc-400">
          Reported <time dateTime={instance.observedAt}>{new Date(instance.observedAt).toLocaleString()}</time>
        </p>
      </section>
      <section className={groupClass}>
        <h4 className="font-medium">Account</h4>
        <p className="text-zinc-400">{instance.accountLabel ?? "No account reported"}</p>
        {connectionId && !onDraft && instance.state !== "ready" ? (
          <button
            type="button"
            className={`${harnessControlClass} justify-self-start`}
            disabled={locked || instance.state === "connecting"}
            onClick={onReconnect}
          >
            Reconnect
          </button>
        ) : null}
        {instance.usage?.quota ? <AccountQuota quota={instance.usage.quota} /> : null}
      </section>
      <section className={groupClass}>
        <h4 className="font-medium">Runtime</h4>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 text-zinc-400">
          <dt>Version</dt>
          <dd className="break-all text-right">{instance.runtimeVersion ?? "Not reported"}</dd>
          {instance.protocolVersion ? (
            <>
              <dt>Protocol version</dt>
              <dd className="break-all text-right">{instance.protocolVersion}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <section className={groupClass}>
        <h4 className="font-medium">Environment</h4>
        <dl className="flex flex-wrap justify-between gap-2 text-zinc-400">
          <dt>Runs in</dt>
          <dd>{location}</dd>
        </dl>
      </section>
      {client.getHarnessModels && connectionId ? (
        <section className={groupClass}>
          <h4 className="font-medium">Models</h4>
          <HarnessModelCheck
            client={client}
            onDraft={onDraft}
            scope={{ workspaceId, environmentId, instanceId, connectionId }}
            label={instance.accountLabel ? `${label} for ${instance.accountLabel}` : label}
            disabled={locked}
          />
        </section>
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
  disabled,
}: {
  client: HarnessConnectionSettingsClient;
  scope: HarnessModelsRequest;
  onDraft?: (target: DraftTarget) => void;
  label: string;
  disabled: boolean;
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
      const result = await loadHarnessModels(client, request);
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
        disabled={disabled || check.state === "loading"}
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
            <button type="button" className={harnessControlClass + " justify-self-start"} disabled={disabled}
              onClick={() => onDraft({ label, models: check.models, scope: { workspaceId, environmentId, instanceId, connectionId } })}>
              Start cloud draft
            </button>
          )}
          {check.models.length > 0 ? (
            <ul aria-label={`Models for ${label}`} className="max-h-48 divide-y divide-zinc-800 overflow-auto rounded-md border ui-muted-divider">
              {check.models.map((model) => (
                <li key={model.id} className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-2">
                  <span>{model.label}</span>
                  <code className="break-all text-sm text-zinc-400">{model.id}</code>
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
      <h5 className="mt-2 text-sm font-medium">Account quota</h5>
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
