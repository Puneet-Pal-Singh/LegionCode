import { Check, KeyRound, RefreshCw, UserRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  HarnessSetupRequestSchema,
  type HarnessKind,
  type HarnessConnectionsListRequest,
  type HarnessConnectionsListResponse,
  type HarnessStatusRequest,
} from "@repo/platform-protocol";

export type HarnessConnectionPlacement = "local" | "cloud";

export interface HarnessConnectionOption {
  connectionId: string;
  label: string;
  provider: string;
  authKind: "api_key" | "oauth" | "external";
}

export type HarnessConnectionQuery = HarnessStatusRequest & {
  placement: HarnessConnectionPlacement;
  harness: HarnessKind;
};

type ConnectionInventory = { scope: HarnessConnectionQuery } & (
  | {
      availability?: "available";
      connections: readonly HarnessConnectionOption[];
    }
  | { availability: "unavailable"; reason: string }
);

/** Returns display-safe connections or an availability reason for the requested scope. */
export type HarnessConnectionLoader = (
  query: HarnessConnectionQuery,
) => Promise<ConnectionInventory>;

/** Scope the saved-connection inventory to the active, authenticated Cloud workspace. */
export function useCloudHarnessConnectionLoader(
  client: { listHarnessConnections?(request: HarnessConnectionsListRequest): Promise<HarnessConnectionsListResponse> } | null,
  scope: HarnessStatusRequest | null,
): HarnessConnectionLoader | undefined {
  const workspaceId = scope?.workspaceId;
  const environmentId = scope?.environmentId;
  return useMemo(() => {
    if (!client || !client.listHarnessConnections || !workspaceId || !environmentId) return undefined;
    const list = client.listHarnessConnections.bind(client);
    return async (query) => {
      if (query.placement !== "cloud" || query.workspaceId !== workspaceId ||
          query.environmentId !== environmentId) {
        throw new Error("Cloud connection inventory scope changed");
      }
      const read = async (providerId?: "opencode-go") => {
        const result = await list({ workspaceId, environmentId, harness: query.harness, providerId });
        if (result.workspaceId !== workspaceId || result.environmentId !== environmentId ||
            result.harness !== query.harness || result.providerId !== providerId)
          throw new Error("Cloud connection inventory scope changed");
        return result;
      };
      const inventories = await Promise.all(query.harness === "opencode"
        ? [read(), read("opencode-go")] : [read()]);
      if (inventories.every((result) => result.availability === "unavailable")) {
        return {
          scope: query,
          availability: "unavailable",
          reason: inventories[0]?.reason ?? "Cloud connections are unavailable for this agent.",
        };
      }
      return {
        scope: query,
        connections: inventories.flatMap((result) =>
          result.connections.filter((item) => item.status === "saved").map((item) => ({
            connectionId: item.connectionId,
            label: item.label,
            provider: item.providerId,
            authKind: item.credentialKind,
          }))),
      };
    };
  }, [client, workspaceId, environmentId]);
}

export const harnessLabels: Record<HarnessKind, string> = {
  codex: "Codex",
  opencode: "OpenCode",
  claude: "Claude Code",
  antigravity: "Antigravity (Gemini)",
};

const providerHints: Record<HarnessKind, string> = {
  codex: "an OpenAI key",
  opencode: "an OpenCode Go or OpenAI key",
  claude: "an Anthropic key",
  antigravity: "a Gemini Developer API key for this workspace",
};

const authLabels: Record<HarnessConnectionOption["authKind"], string> = {
  api_key: "API key",
  oauth: "OAuth",
  external: "Provider-managed",
};

export const harnessControlClass =
  "rounded-md border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface)] px-2 py-1 text-[var(--lc-color-text-primary)] focus-visible:outline-2 focus-visible:outline-white/80 disabled:opacity-50";

export type ConnectionChoice = { harness: HarnessKind; connectionId: string; label: string };

function matchesQuery(a: HarnessConnectionQuery, b: HarnessConnectionQuery) {
  return (
    a.workspaceId === b.workspaceId &&
    a.environmentId === b.environmentId &&
    a.placement === b.placement &&
    a.harness === b.harness
  );
}

function validConnections(connections: readonly HarnessConnectionOption[]) {
  const ids = new Set<string>();
  for (const option of connections) {
    const id = HarnessSetupRequestSchema.shape.connectionId.safeParse(
      option.connectionId,
    );
    if (
      !id.success ||
      id.data !== option.connectionId ||
      ids.has(option.connectionId) ||
      !option.label.trim() ||
      !option.provider.trim() ||
      !Object.hasOwn(authLabels, option.authKind)
    ) return false;
    ids.add(option.connectionId);
  }
  return true;
}

interface Props {
  harness: HarnessKind;
  scope: HarnessStatusRequest;
  placement: HarnessConnectionPlacement;
  loadConnections: HarnessConnectionLoader;
  refresh: number;
  active: boolean;
  locked: boolean;
  onConfigure: (choice: ConnectionChoice) => void;
}

export function HarnessConnectionSetup({
  harness,
  scope,
  placement,
  loadConnections,
  refresh,
  active,
  locked,
  onConfigure,
}: Props) {
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState("");
  const [loaded, setLoaded] = useState<{
    loader: HarnessConnectionLoader;
    query: HarnessConnectionQuery;
    refresh: number;
    inventory: ConnectionInventory | null;
  } | null>(null);
  const { workspaceId, environmentId } = scope;

  useEffect(() => {
    if (!active) return;
    let current = true;
    const query = { workspaceId, environmentId, placement, harness };

    async function load() {
      let inventory: ConnectionInventory | null = null;
      try {
        const result = await loadConnections(query);
        if (
          matchesQuery(result.scope, query) &&
          (result.availability === "unavailable"
            ? Boolean(result.reason.trim())
            : validConnections(result.connections))
        ) inventory = result;
      } catch {
        // A failed request is distinct from a scoped unavailable result.
      }
      if (current)
        setLoaded({ loader: loadConnections, query, refresh, inventory });
    }

    void load();
    return () => {
      current = false;
    };
  }, [
    workspaceId,
    environmentId,
    placement,
    harness,
    loadConnections,
    refresh,
    retry,
    active,
  ]);

  const result =
    loaded &&
    matchesQuery(loaded.query, { workspaceId, environmentId, placement, harness }) &&
    loaded.loader === loadConnections &&
    loaded.refresh === refresh
      ? loaded
      : null;
  const inventory = result?.inventory;
  const choices =
    inventory && inventory.availability !== "unavailable"
      ? inventory.connections
      : [];
  const selection = choices.find((option) => option.connectionId === selected);


  return (
    <div className="grid gap-2 rounded-lg border border-[var(--lc-color-border-subtle)] p-3">
      {!result ? (
        <p role="status">Loading saved connections…</p>
      ) : null}
      {inventory === null ? (
        <p role="alert">
          Saved connections could not be loaded. Refresh to try again.
        </p>
      ) : null}
      {inventory?.availability === "unavailable" ? (
        <p role="status">{inventory.reason}</p>
      ) : inventory && choices.length === 0 ? (
        <p>Save {providerHints[harness]} in Providers, then return here.</p>
      ) : null}
      {result && <button type="button" className="lc-key-action justify-self-start" disabled={locked}
        onClick={() => { setSelected(""); setLoaded(null); setRetry(value => value + 1); }}>
        <RefreshCw size={14} aria-hidden /> Refresh accounts
      </button>}
      {choices.length > 0 && <div role="group" aria-label="Account" className="lc-agent-options">
        {choices.map(option => {
          const Icon = option.authKind === "api_key" ? KeyRound : UserRound;
          const chosen = selection?.connectionId === option.connectionId;
          return <button type="button" key={option.connectionId} disabled={locked} aria-pressed={chosen}
            className="lc-agent-option" onClick={() => setSelected(option.connectionId)}>
            <Icon size={20} aria-hidden />
            <span><strong>{option.label}</strong>
              <small>{option.provider} · {authLabels[option.authKind]}</small></span>
            {chosen && <Check size={16} aria-hidden />}
          </button>;
        })}
      </div>}
      {choices.length > 0 ? (
        <button
          type="button"
          className={`${harnessControlClass} justify-self-start`}
          disabled={locked || !selection}
          onClick={() => {
            if (selection) onConfigure({ harness, connectionId: selection.connectionId, label: selection.label });
          }}
        >
          Continue
        </button>
      ) : null}
    </div>
  );
}
