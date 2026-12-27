import { AgentProviderDialog } from "./AgentProviderDialog.js";
import { AgentProviderKey } from "./AgentProviderKey.js";
import type { ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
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
      const read = async (providerId?: HarnessConnectionsListRequest["providerId"]) => {
        const result = await list({ workspaceId, environmentId, harness: query.harness, providerId });
        if (result.workspaceId !== workspaceId || result.environmentId !== environmentId ||
            result.harness !== query.harness || result.providerId !== providerId)
          throw new Error("Cloud connection inventory scope changed");
        return result;
      };
      const inventories = await Promise.all(query.harness === "opencode"
        ? [read(), read("opencode-go"), read("opencode-zen")] : [read()]);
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
  antigravity: "Antigravity",
};

const cloudKeys: Record<HarnessKind, string[]> = {
  codex: ["openai"], claude: ["anthropic"], opencode: ["openai", "opencode-go", "opencode-zen"], antigravity: ["google"],
};

const providerHints: Record<HarnessKind, string> = {
  codex: "an OpenAI key",
  opencode: "an OpenCode Go, OpenCode Zen, or OpenAI key",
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

type ConnectionChoice = { harness: HarnessKind; connectionId: string };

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
  provider?: ProviderSettingsPort;
  onProviderSaved: () => void;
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
  onConfigure, provider, onProviderSaved,
}: Props) {
  const [addingKey, setAddingKey] = useState(false);
  useEffect(() => { if (!active) setAddingKey(false); }, [active]);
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
  const available = cloudKeys[harness].filter(id => provider?.catalog.some(p => p.providerId === id) &&
    !provider.credentials.some(c => c.providerId === id) && !choices.some(c => c.provider === id));
  const canAdd = active && provider?.credentialStorage === "cloud" && placement === "cloud" &&
    inventory && inventory.availability !== "unavailable" && available.length > 0;
  const selection = choices.length === 1 ? choices[0] : choices.find(option => option.connectionId === selected);
  function accountLabel(option: HarnessConnectionOption) {
    const name = provider?.catalog.find(p => p.providerId === option.provider)?.displayName ?? option.provider;
    return [name, option.label, authLabels[option.authKind]].join(" · ");
  }


  return (
    <>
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
      ) : inventory && !canAdd && choices.length === 0 ? (
        <p>Save {providerHints[harness]} in Providers, then return here.</p>
      ) : null}
      {canAdd && provider && (addingKey && harness === "opencode" ? (
        <AgentProviderDialog entries={available.map(id => ({ id, name: provider.catalog.find(p => p.providerId === id)?.displayName ?? id }))}
          close={() => setAddingKey(false)}
          renderProvider={id => <AgentProviderKey provider={provider} ids={[id]} save={provider.connectCredential}
            done={() => { setAddingKey(false); setSelected(""); onProviderSaved(); }} />} />
      ) : addingKey ? <>
        <AgentProviderKey provider={provider} ids={available} save={provider.connectCredential}
          done={() => { setAddingKey(false); setSelected(""); onProviderSaved(); }}
          cancel={() => setAddingKey(false)} />
        <button className="lc-key-action" type="button" onClick={() => setAddingKey(false)}>Cancel</button>
      </> : <div className="lc-agent-buttons">
        <button type="button" className="lc-key-action" disabled={locked} onClick={() => setAddingKey(true)}>{harness === "opencode" ? "Add provider" : "Add API key"}</button>
      </div>)}
      {choices.length > 0 && !(canAdd && addingKey) && (
        <div className="lc-agent-method">
          {choices.length === 1 && selection ? (
            <div className="lc-agent-brand">
              <ProviderIcon providerId={selection.provider} />
              <div><h3>{accountLabel(selection)}</h3><p>Saved in Cloud. Connect to check available models.</p></div>
            </div>
          ) : (
            <select aria-label="Saved account" className="lc-key-action" disabled={locked}
              value={selection?.connectionId ?? ""} onChange={event => setSelected(event.target.value)}>
              <option value="">Choose an account</option>
              {choices.map(option => <option key={option.connectionId} value={option.connectionId}>
                {accountLabel(option)}
              </option>)}
            </select>
          )}
          <button type="button" className="lc-key-action lc-agent-primary shrink-0"
            disabled={locked || !selection}
            onClick={() => {
              if (selection) onConfigure({ harness, connectionId: selection.connectionId });
            }}>
            Connect to workspace
          </button>
        </div>
      )}
    </>
  );
}
