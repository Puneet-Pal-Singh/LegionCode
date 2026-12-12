import { useEffect, useRef, useState, type ReactNode } from "react";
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

  useEffect(() => {
    let active = true;
    const load = () => {
      void preferences(account).then(next => {
        if (!active) return;
        checkedTools.clear();
        for (const [id, auth] of tokens) {
          if (!next.some(s => s.id === id && s.enabled && s.endpoint === auth.endpoint)) tokens.delete(id);
        }
        setServers(next);
        setError("");
      }).catch(() => {
        if (active) {
          setError("Cannot load MCP servers. Check browser storage permissions.");
          setServers([]);
          tokens.clear();
        }
      }).finally(() => { if (active) setLoading(false); });
    };
    load();
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("legioncode.mcp:" + account) : null;
    changes.current = channel;
    if (channel) channel.onmessage = load;
    return () => { active = false; checkedTools.clear(); tokens.clear(); channel?.close(); changes.current = null; };
  }, [account, tokens, checkedTools]);

  async function save(update: (items: McpServer[]) => McpServer[]) {
    const next = await preferences(account, update);
    setServers(next);
    changes.current?.postMessage("changed");
  }

  function authorize(server: McpServer, bearer: string) {
    if (!validBearer(bearer)) throw new McpNotice("Enter the token only, without the Bearer prefix.");
    checkedTools.delete(server.id);
    if (bearer) tokens.set(server.id, { endpoint: server.endpoint, token: bearer });
    else tokens.delete(server.id);
    setServers(items => items.map(item => item.id === server.id ? { ...item } : item));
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
      checkedTools.delete(server.id);
      tokens.delete(server.id);
    },
    async connect(server, signal) {
      const { discover } = await import("./client");
      signal.throwIfAborted();
      const auth = tokens.get(server.id);
      if (!server.enabled || !servers.includes(server) || (auth && auth.endpoint !== server.endpoint))
        throw new McpNotice("Select an enabled server.");
      checkedTools.delete(server.id);
      const catalog = await discover(server.endpoint, auth?.token ?? "", signal);
      signal.throwIfAborted();
      checkedTools.set(server.id, catalog.entries.filter(e => e.kind === "tool")
        .map(({ name, description }) => ({ name, description: description?.slice(0, 512) })));
      return catalog;
    },
  };
  return <McpAccount.Provider value={value}>{children}</McpAccount.Provider>;
}
