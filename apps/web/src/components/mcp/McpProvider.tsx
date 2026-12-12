import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { McpAccount, type Account } from "./account";
import { McpNotice, serverRecord, validBearer, type McpServer } from "./endpoint";
import { preferences } from "./preferences";

export function McpProvider({ account, children }: { account?: string; children: ReactNode }) {
  return account ? <VerifiedAccount key={account} account={account}>{children}</VerifiedAccount> : children;
}

function VerifiedAccount({ account, children }: { account: string; children: ReactNode }) {
  const changes = useRef<BroadcastChannel | null>(null);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [checkedTools] = useState<Account["checkedTools"]>(() => new Map());
  const [tokens] = useState(() => new Map<string, { endpoint: string; token: string }>());

  // An open dialog and its request are bound to the identity of one server.
  // Preserve that identity across unrelated writes, including from other tabs.
  const activeServers = useRef<McpServer[]>([]);
  const reconcile = useCallback((next: McpServer[]) => {
    const previous = new Map(activeServers.current.map(server => [server.id, server]));
    const retained = new Set<string>();
    activeServers.current = next.map(server => {
      const prior = previous.get(server.id);
      if (!prior || prior.endpoint !== server.endpoint || prior.enabled !== server.enabled ||
          prior.name !== server.name) return server;
      if (server.enabled) retained.add(server.id);
      return prior;
    });
    for (const id of checkedTools.keys()) if (!retained.has(id)) checkedTools.delete(id);
    for (const id of tokens.keys()) if (!retained.has(id)) tokens.delete(id);
    setServers(activeServers.current);
  }, [checkedTools, tokens]);

  useEffect(() => {
    let active = true;
    const load = () => {
      void preferences(account).then(next => {
        if (!active) return;
        reconcile(next);
        setError("");
      }).catch(() => {
        if (active) {
          setError("Cannot load MCP servers. Check browser storage permissions.");
          reconcile([]);
        }
      }).finally(() => { if (active) setLoading(false); });
    };
    load();
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("legioncode.mcp:" + account) : null;
    changes.current = channel;
    if (channel) channel.onmessage = load;
    return () => { active = false; checkedTools.clear(); tokens.clear(); channel?.close(); changes.current = null; };
  }, [account, tokens, checkedTools, reconcile]);

  async function save(update: (items: McpServer[]) => McpServer[]) {
    const next = await preferences(account, update);
    reconcile(next);
    changes.current?.postMessage("changed");
  }

  function authorize(server: McpServer, bearer: string) {
    if (!validBearer(bearer)) throw new McpNotice("Enter the token only, without the Bearer prefix.");
    if (!activeServers.current.some(item => item.id === server.id && item.enabled && item.endpoint === server.endpoint))
      throw new McpNotice("Select an enabled server.");
    checkedTools.delete(server.id);
    if (bearer) tokens.set(server.id, { endpoint: server.endpoint, token: bearer });
    else tokens.delete(server.id);
    activeServers.current = activeServers.current.map(item => item.id === server.id ? { ...item } : item);
    setServers(activeServers.current);
  }

  const value: Account = {
    servers, loading, error, authorize, checkedTools,
    hasBearer: server => tokens.get(server.id)?.endpoint === server.endpoint,
    async add(name, endpoint, bearer) {
      let server: McpServer;
      try {
        server = serverRecord.parse({ id: crypto.randomUUID(), name, endpoint, enabled: true });
      } catch {
        throw new McpNotice("Enter a short name and an HTTPS endpoint without user info, queries or fragments. Local loopback HTTP is also supported.");
      }
      if (!validBearer(bearer)) throw new McpNotice("Enter the token only, without the Bearer prefix.");
      if (bearer && (server.name.includes(bearer) || server.endpoint.includes(bearer)))
        throw new McpNotice("Keep credentials out of the server name and URL.");
      await save(items => {
        if (items.length >= 32) throw new McpNotice("Remove a server before adding another.");
        if (items.some(s => s.endpoint === server.endpoint || s.name === server.name))
          throw new McpNotice("This endpoint or name already exists.");
        return [...items, server];
      });
      authorize(server, bearer);
    },
    async change(server, action) {
      await save(items => items.flatMap(item => {
        if (item.id !== server.id) return [item];
        return action === "remove" ? [] : [{ ...item, enabled: action === "enable" }];
      }));
    },
    async connect(server, signal) {
      const { discover } = await import("./client");
      signal.throwIfAborted();
      const auth = tokens.get(server.id);
      if (!server.enabled || !activeServers.current.includes(server) || (auth && auth.endpoint !== server.endpoint))
        throw new McpNotice("Select an enabled server.");
      checkedTools.delete(server.id);
      const catalog = await discover(server.endpoint, auth?.token ?? "", signal);
      signal.throwIfAborted();
      if (!activeServers.current.includes(server)) throw new McpNotice("The server changed. Select it again.");
      checkedTools.set(server.id, catalog.entries.filter(e => e.kind === "tool")
        .map(({ name, description }) => ({ name, description: description?.slice(0, 512) })));
      return catalog;
    },
  };
  return <McpAccount.Provider value={value}>{children}</McpAccount.Provider>;
}
