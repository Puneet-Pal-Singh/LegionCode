import { useState } from "react";
import type { McpCommand, Server } from "../../shared/mcp";
import { button } from "./McpEditor";

interface Props {
  server: Server;
  checking: boolean;
  run: (command: McpCommand) => void;
}

/** The parent keys each server by revision, so drafts reset after a successful change. */
export function McpServerAccess({ server, checking, run }: Props) {
  const { revision, name, tools, checked, enabled } = server;
  const [query, setQuery] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [selected, select] = useState(() => server.selected ?? tools.map(tool => tool.name));
  const search = query.trim().toLowerCase();
  const visible = tools.filter(tool => !search ||
    (tool.name + " " + tool.description).toLowerCase().includes(search));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-all font-semibold">{name}</h3>
          <p className="mt-1 text-xs text-zinc-400" role="status">
            {server.config.type === "stdio" ? "Local · stdio" : "Streamable HTTP"} ·{" "}
            {checking ? "Checking…" : checked ? "Checked " + new Date(checked).toLocaleString() : "Not checked"}
          </p>
          {server.config.type === "http" && server.config.oauth && (
            <p className="mt-1 break-all text-xs text-zinc-400">
              {new URL(server.config.url).origin} · {server.signedIn ? "Signed in" : "Sign in required"}
              {server.signedIn && " · Disconnecting disables tools and forgets credentials on this device."}
            </p>
          )}
        </div>
        <button className={button} disabled={!enabled && (!checked || (tools.length > 0 && !selected.length))}
          role="switch" aria-checked={enabled} aria-label={"Enable " + name}
          onClick={() => run({ action: "toggle", revision, enabled: !enabled, selected })}>
          <span className={"size-2 rounded-full " + (enabled ? "bg-emerald-400" : "bg-zinc-500")} />
          {enabled ? "Enabled" : checked ? "Confirm & enable" : "Disabled"}
        </button>
      </div>
      {checked && !tools.length && (
        <p className="text-amber-300">No tools returned. Enable to browse any prompts and resources in the composer.</p>
      )}
      {!!tools.length && (
        <details onToggle={event => setReviewing(event.currentTarget.open)}>
          <summary className="cursor-pointer text-zinc-300">
            {selected.length} of {tools.length} {tools.length === 1 ? "tool" : "tools"} selected · Review access
          </summary>
          <p className="my-2 text-xs text-zinc-400">
            {enabled
              ? "Disable this server to change access. Refreshing requires confirmation again."
              : "Only selected tools will be included in new Build chats. Confirm to save your selection."}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input type="search" placeholder="Filter tools" aria-label={"Filter tools on " + name}
              className="ui-input min-w-0 flex-1 px-2 py-1.5 text-sm"
              value={query} onChange={event => setQuery(event.target.value)} />
            {!enabled && (
              <>
                <button className="text-xs text-zinc-300 hover:underline" onClick={() => select(tools.map(t => t.name))}>
                  Select all
                </button>
                <button className="text-xs text-zinc-300 hover:underline" onClick={() => select([])}>Clear all</button>
              </>
            )}
          </div>
          <div className="mt-2 max-h-64 divide-y divide-white/10 overflow-auto">
            {!visible.length && <p role="status" className="py-2 text-zinc-400">No matching tools</p>}
            {reviewing && visible.map(tool => {
              const included = selected.includes(tool.name);
              return (
                <div key={tool.name} className="flex items-start gap-2 py-2.5">
                  <input type="checkbox" checked={included} disabled={enabled} className="mt-0.5"
                    aria-label={"Allow " + tool.name + " on " + name}
                    onChange={() => select(included ? selected.filter(id => id !== tool.name) : [...selected, tool.name])} />
                  <details className="min-w-0 flex-1">
                    <summary className="cursor-pointer break-all font-mono text-xs">{tool.name}</summary>
                    <p className="my-2 break-words text-zinc-400">{tool.description || "No description provided."}</p>
                    <pre className="whitespace-pre-wrap break-all text-xs text-zinc-400">
                      {JSON.stringify(JSON.parse(tool.schema), null, 2)}
                    </pre>
                  </details>
                </div>
              );
            })}
          </div>
        </details>
      )}
    </>
  );
}
