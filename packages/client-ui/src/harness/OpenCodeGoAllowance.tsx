import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  HarnessOpenCodeGoQuotaRequestSchema,
  type HarnessConnectionMetadata,
  type HarnessConnectionsListRequest,
  type HarnessConnectionsListResponse,
  type HarnessOpenCodeGoQuotaRequest,
  type HarnessOpenCodeGoQuotaResponse,
  type HarnessStatusRequest,
} from "@repo/platform-protocol";
import { harnessControlClass } from "./HarnessConnectionSetup.js";

interface Props {
  client: {
    listHarnessConnections?(
      params: HarnessConnectionsListRequest,
    ): Promise<HarnessConnectionsListResponse>;
    checkOpenCodeGoQuota?(
      params: HarnessOpenCodeGoQuotaRequest,
      signal?: AbortSignal,
    ): Promise<HarnessOpenCodeGoQuotaResponse>;
  };
  scope: HarnessStatusRequest;
  onOpenProviders?: () => void;
}

type Inventory =
  | { state: "loading" | "unavailable" }
  | { state: "available"; connections: readonly HarnessConnectionMetadata[] };

type Allowance =
  | { state: "idle" | "checking" | "unavailable" }
  | { state: "observed"; result: HarnessOpenCodeGoQuotaResponse };

const secondaryText = "text-[var(--lc-color-text-secondary)]";

const outcomeLabels = {
  key_rejected: "OpenCode rejected the saved key.",
  no_entitlement: "This key has no OpenCode Go allowance.",
  unavailable: "OpenCode Go allowance is unavailable.",
} satisfies Record<Exclude<HarnessOpenCodeGoQuotaResponse["outcome"], "verified">, string>;

export function OpenCodeGoAllowance({ client, scope, onOpenProviders }: Props) {
  const title = useId();
  const connectionInput = useId();
  const { environmentId, workspaceId } = scope;
  const [inventory, setInventory] = useState<Inventory>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const [connectionId, setConnectionId] = useState("");
  const [allowance, setAllowance] = useState<Allowance>({ state: "idle" });
  const activeCheck = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    let current = true;
    setInventory({ state: "loading" });
    setConnectionId("");
    setAllowance({ state: "idle" });

    async function loadConnections() {
      try {
        const result = await client.listHarnessConnections?.({
          environmentId,
          workspaceId,
          harness: "opencode",
          providerId: "opencode-go",
        });
        if (!current) return;
        if (
          result?.availability !== "available" ||
          result.environmentId !== environmentId ||
          result.workspaceId !== workspaceId ||
          result.harness !== "opencode" ||
          result.providerId !== "opencode-go"
        ) {
          setInventory({ state: "unavailable" });
          return;
        }
        setInventory({
          state: "available",
          connections: result.connections.filter((connection) =>
            connection.status === "saved" && connection.providerId === "opencode-go"),
        });
      } catch {
        if (current) setInventory({ state: "unavailable" });
      }
    }

    void loadConnections();
    return () => {
      current = false;
      activeCheck.current?.abort();
      activeCheck.current = null;
    };
  }, [client, environmentId, workspaceId, revision]);

  function resetCheck() {
    activeCheck.current?.abort();
    activeCheck.current = null;
    setAllowance({ state: "idle" });
  }

  async function checkAllowance() {
    if (
      activeCheck.current ||
      !client.checkOpenCodeGoQuota ||
      inventory.state !== "available" ||
      !inventory.connections.some((connection) => connection.connectionId === connectionId)
    ) return;

    const request = HarnessOpenCodeGoQuotaRequestSchema.safeParse({
      workspaceId,
      environmentId,
      connectionId,
    });
    if (!request.success) {
      setAllowance({ state: "unavailable" });
      return;
    }

    const controller = new AbortController();
    activeCheck.current = controller;
    setAllowance({ state: "checking" });
    try {
      const result = await client.checkOpenCodeGoQuota(request.data, controller.signal);
      if (activeCheck.current !== controller) return;
      setAllowance(
        result.workspaceId === workspaceId &&
          result.environmentId === environmentId &&
          result.connectionId === connectionId
          ? { state: "observed", result }
          : { state: "unavailable" },
      );
    } catch {
      if (activeCheck.current === controller) setAllowance({ state: "unavailable" });
    } finally {
      if (activeCheck.current === controller) activeCheck.current = null;
    }
  }

  const connections = inventory.state === "available" ? inventory.connections : [];
  return (
    <section aria-labelledby={title} className="my-4 grid gap-3 border-t border-[var(--lc-color-border-subtle)] pt-4 text-sm">
      <h3 id={title} className="text-base font-semibold">OpenCode Go allowance</h3>
      {connections.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label htmlFor={connectionInput} className="grid gap-1">
            Connection
            <select
              id={connectionInput}
              className={harnessControlClass}
              value={connectionId}
              onChange={(event) => {
                resetCheck();
                setConnectionId(event.currentTarget.value);
              }}
            >
              <option value="">Select a saved connection</option>
              {connections.map((connection) => (
                <option key={connection.connectionId} value={connection.connectionId}>
                  {connection.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={harnessControlClass}
            disabled={!connectionId || allowance.state === "checking"}
            onClick={() => void checkAllowance()}
          >
            Check allowance
          </button>
        </div>
      )}
      <div role="status" className={secondaryText}>
        {inventory.state === "loading" && <p>Loading saved OpenCode Go connections…</p>}
        {inventory.state === "unavailable" && <p>Saved OpenCode Go connections are unavailable.</p>}
        {inventory.state === "available" && connections.length === 0 && (
          <p>No saved OpenCode Go connections for this workspace.</p>
        )}
        {allowance.state === "checking" && <p>Checking allowance…</p>}
        {allowance.state === "unavailable" && <p>OpenCode Go allowance is unavailable.</p>}
        {allowance.state === "observed" && <AllowanceReading result={allowance.result} />}
      </div>
      <div className="flex flex-wrap gap-2">
        {inventory.state !== "loading" && (
          <button type="button" className={harnessControlClass} onClick={() => {
            resetCheck();
            setRevision((value) => value + 1);
          }}>
            Refresh connections
          </button>
        )}
        {inventory.state === "available" && connections.length === 0 && onOpenProviders && (
          <button type="button" className={harnessControlClass} onClick={onOpenProviders}>
            Open Providers
          </button>
        )}
      </div>
    </section>
  );
}

function AllowanceReading({ result }: { result: HarnessOpenCodeGoQuotaResponse }) {
  const { outcome, quota } = result;
  return (
    <>
      {outcome !== "verified" && <p>{outcomeLabels[outcome]}</p>}
      {quota.checkedAt !== null && (
        <p>Checked <time dateTime={quota.checkedAt}>{new Date(quota.checkedAt).toLocaleString()}</time></p>
      )}
      {outcome === "verified" && quota.state === "fresh" && (
        <dl className="mt-2 grid gap-1">
          {quota.windows.map((window, index) => (
            <div key={`${window.bucketId ?? "window"}-${index}`} className="flex flex-wrap gap-x-2">
              <dt className="font-medium">{window.label ?? "Allowance window"}</dt>
              <dd>
                {window.utilizationPercent === null ? "Usage unavailable" : `${window.utilizationPercent}% used`}
                {window.resetsAt !== null && (
                  <> · Resets <time dateTime={window.resetsAt}>{new Date(window.resetsAt).toLocaleString()}</time></>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
