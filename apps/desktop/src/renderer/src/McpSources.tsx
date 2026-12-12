import { ChevronRight, Globe, RefreshCw, Search, Terminal } from "lucide-react";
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
      <label className="ui-input flex items-center gap-2 px-3 py-2 focus-within:ring-1 focus-within:ring-blue-400">
        <Search size={16} className="text-zinc-400" />
        <input type="search" className="min-w-0 flex-1 bg-transparent outline-none"
          value={query} aria-label="Search recommended servers" placeholder="Search recommended servers"
          onChange={event => setQuery(event.target.value)} />
      </label>
      <p className="text-xs text-zinc-400">Choose a server to review its settings. Sign in or check the connection after saving.</p>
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
        <h3 className="font-medium">Found in your agents</h3>
        <button className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white" disabled={!result}
          onClick={() => refresh(scan + 1)}><RefreshCw size={13} /> Rescan</button>
      </div>
      <p className="text-xs leading-5 text-zinc-400">Review a copy from this device. Original files stay unchanged. Sign in separately here.</p>
      {!result ? <p role="status">Looking for servers…</p> : (
        <>
          {result.candidates.length > 0 && <div className="ui-surface-section divide-y divide-white/10">
            {result.candidates.map(({ entry, sources, needsInput }, index) => {
              const config = entry.config;
              const match = matchingServer(servers, entry);
              const Icon = config.type === "http" ? Globe : Terminal;
              return (
                <div key={index} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Icon size={16} className="text-zinc-400" />
                  <div className="min-w-0 flex-1">
                    <div className="break-all font-medium">{entry.name}</div>
                    <div className="truncate font-mono text-xs text-zinc-400">{config.type === "http" ? config.url : config.command}</div>
                    {match && <div className="break-words text-xs text-amber-300">Also used by {match.name}</div>}
                  </div>
                  <span className="text-xs text-zinc-400">{sources.join(" · ")}</span>
                  <button className="rounded-md border border-white/10 px-3 py-1 hover:bg-white/5"
                    aria-label={"Review " + entry.name + " from " + sources.join(", ")}
                    onClick={() => add(entry, needsInput)}>{match || needsInput ? "Review" : "Add"}</button>
                </div>
              );
            })}
          </div>}
          {!result.candidates.length && !result.notices.length &&
            <p className="text-xs text-zinc-400">No other servers found on this device.</p>}
          {result.notices.map((notice, i) => <p key={i} className="text-xs text-amber-200">{notice}</p>)}
        </>
      )}
    </section>
  );
}
