import { ConnectionGroup, ConnectionSearch, connectionAction } from "@legioncode/client-ui";
import { ChevronRight, Globe, RefreshCw, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import type { Draft, Server } from "../../shared/mcp";
import type { AgentDiscovery } from "../../shared/mcpDiscovery";
import { recommendations } from "./mcpDirectory";

interface Props {
  servers: Server[];
  add: (entry: Draft, needsInput?: boolean) => void;
}

function matchingServer(servers: Server[], entry: Draft) {
  const target = entry.config;
  return servers.find(({ config }) => {
    if (config.type === "http" && target.type === "http") return config.url === target.url;
    return config.type === "stdio" && target.type === "stdio" && config.command === target.command &&
      JSON.stringify(config.args) === JSON.stringify(target.args);
  });
}

export function McpRecommendations({ servers, add }: Props) {
  const [query, setQuery] = useState("");
  const needle = query.toLowerCase().trim();
  const items = recommendations.filter(({ title, purpose, entry }) =>
    [title, purpose, entry.config.type].join(" ").toLowerCase().includes(needle));
  return (
    <div className="space-y-4">
      <div className="lc-connection-heading flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Recommended servers</h3>
        <ConnectionSearch label="Search recommended servers" value={query} onChange={setQuery} />
      </div>
      <p className="lc-settings-note text-zinc-400">Select a server to review its settings. After saving, check the connection and sign in if needed.</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2">
        {items.map(({ title, purpose, entry }) => {
          const installed = matchingServer(servers, entry);
          const remote = entry.config.type === "http";
          return (
            <button key={entry.name} type="button" onClick={() => add(entry)}
              className="group flex min-w-0 items-center gap-3 rounded-xl border border-white/10 px-3 py-3.5 text-left hover:border-white/20 hover:bg-white/[.04] focus-visible:ring-2">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/[.06] font-mono font-medium text-zinc-200">
                {remote ? title.slice(0, 2) : <Terminal size={17} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{title}</span>
                <span className="block text-xs text-zinc-400">{installed ? "Configured · Add another" : purpose}</span>
              </span>
              <ChevronRight size={15} className="shrink-0 text-zinc-600 group-hover:text-white" />
            </button>
          );
        })}
      </div>
      {!items.length && <p role="status" className="py-6 text-center text-zinc-400">No matches. Try another search or add a custom server.</p>}
    </div>
  );
}

export function McpAgentSources({ servers, add }: Props) {
  const [scan, refresh] = useState(0);
  const [result, setResult] = useState<AgentDiscovery>();
  useEffect(() => {
    let live = true;
    setResult(undefined);
    void window.desktop.discoverMcp().then(rows => {
      if (live) setResult(rows);
    }).catch(() => {
      if (live) setResult({ candidates: [], notices: ["Could not scan agent settings. Try Import."] });
    });
    return () => { live = false; };
  }, [scan]);
  return (
    <section className="space-y-3 pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">Found in your agents</h3>
        <button className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white" disabled={!result}
          onClick={() => refresh(scan + 1)}><RefreshCw size={13} /> Rescan</button>
      </div>
      <p className="lc-settings-note text-zinc-400">Review a copy from this device. Original files stay unchanged. Sign in separately here.</p>
      {!result ? <p role="status">Looking for servers…</p> : (
        <>
          {result.candidates.length > 0 && <ConnectionGroup>
            {result.candidates.map(({ entry, sources, needsInput }, index) => {
              const config = entry.config;
              const match = matchingServer(servers, entry);
              const Icon = config.type === "http" ? Globe : Terminal;
              return (
                <div key={index} className="lc-catalog-row flex flex-wrap items-center gap-3 px-4 py-3">
                  <Icon size={16} className="text-zinc-400" />
                  <div className="lc-connection-label min-w-0 flex-1">
                    <div className="break-all font-medium">{entry.name}</div>
                    <div className="truncate font-mono text-xs text-zinc-400">{config.type === "http" ? config.url : config.command}</div>
                    {match && <div className="break-words text-xs text-amber-300">Also used by {match.name}</div>}
                  </div>
                  <span className="text-xs text-zinc-400">{sources.join(" · ")}</span>
                  <button className={connectionAction}
                    aria-label={"Review " + entry.name + " from " + sources.join(", ")}
                    onClick={() => add(entry, needsInput)}>{match || needsInput ? "Review" : "Add"}</button>
                </div>
              );
            })}
          </ConnectionGroup>}
          {!result.candidates.length && !result.notices.length &&
            <p className="text-xs text-zinc-400">No other servers found on this device.</p>}
          {result.notices.map((notice, i) => <p key={i} className="text-xs text-amber-200">{notice}</p>)}
        </>
      )}
    </section>
  );
}
