import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
  HarnessInstanceStatus,
  HarnessModelsRequest,
  HarnessModelsResponse,
  HarnessStatusRequest,
} from "@repo/platform-protocol";
import { CloudDraftModel } from "./CloudAgentOptions.js";
import { newestModelsFirst } from "../provider/modelOrder.js";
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
  return { ...result, models: newestModelsFirst(result.models) };
}

export function HarnessConnectionDetails({
  instance,
  addAccount,
  client,
  locked,
  location,
  onDraft,
  onReconnect,
}: {
  instance: HarnessInstanceStatus;
  addAccount: ReactNode;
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
      <div className="lc-agent-method">
        <div>
          <h3>{instance.accountLabel ?? label}</h3>
          <p role="status">{healthLabels[instance.state]}{instance.reason && ` · ${instance.reason}`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {addAccount}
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
        </div>
      </div>
      {instance.usage?.quota && <details className="lc-agent-disclosure">
        <summary>Usage</summary>
        <AccountQuota quota={instance.usage.quota} />
      </details>}
      {client.getHarnessModels && connectionId ? (
        <details className="lc-agent-disclosure">
          <summary>Check model availability</summary>
          <HarnessModelCheck
            client={client}
            kind={instance.harness}
            onDraft={onDraft}
            scope={{ workspaceId, environmentId, instanceId, connectionId }}
            label={instance.accountLabel ? `${label} · ${instance.accountLabel}` : label}
            disabled={locked}
          />
        </details>
      ) : null}
      <details className="lc-agent-disclosure">
        <summary>Connection details</summary>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 text-zinc-400">
          <dt>Version</dt>
          <dd className="break-all text-right">{instance.runtimeVersion ?? "Not reported"}</dd>
          {instance.protocolVersion ? (
            <>
              <dt>Protocol version</dt>
              <dd className="break-all text-right">{instance.protocolVersion}</dd>
            </>
          ) : null}
          <dt>Runs in</dt>
          <dd className="text-right">{location}</dd>
          <dt>Last checked</dt>
          <dd className="text-right"><time dateTime={instance.observedAt}>{new Date(instance.observedAt).toLocaleString()}</time></dd>
        </dl>
      </details>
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
      accountRevision?: string;
    };

function HarnessModelCheck({
  kind,
  client,
  onDraft,
  scope: { workspaceId, environmentId, instanceId, connectionId },
  label,
  disabled,
}: {
  client: HarnessConnectionSettingsClient;
  kind: HarnessInstanceStatus["harness"];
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
        accountRevision: result.accountRevision,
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
          {onDraft && check.models.length > 0 && !check.accountRevision && <p role="alert">Account unavailable. Refresh models before starting a draft.</p>}
          {onDraft && check.models.length > 0 && check.accountRevision && <CloudDraftModel kind={kind} models={check.models} />}
          {onDraft && check.models.length > 0 && check.accountRevision && (
            <button type="button" className={harnessControlClass + " justify-self-start"} disabled={disabled}
              onClick={() => check.accountRevision && onDraft({ kind, label, models: check.models,
                accountRevision: check.accountRevision, scope: { workspaceId, environmentId, instanceId, connectionId } })}>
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
