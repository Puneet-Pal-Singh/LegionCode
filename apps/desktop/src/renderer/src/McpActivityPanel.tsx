import type { Server } from "../../shared/mcp";
import { button } from "./McpEditor";

const labels = { signIn: "Sign-in", call: "Tool call", preview: "Content preview", check: "Connection check" };

export function McpActivityPanel({ servers, refresh, busy }: {
  servers: Server[];
  refresh: () => void;
  busy: boolean;
}) {
  const events = servers.flatMap(server => (server.activity?.events ?? []).map(event => ({
    ...event, server: server.name,
  }))).sort((a, b) => b.at.localeCompare(a.at));
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs leading-5 text-zinc-400">This app session only. The last 20 operations per server are shown without arguments or results.</p>
        <button className={button} disabled={busy} onClick={refresh}>Refresh</button>
      </div>
      <div className="divide-y divide-white/10">
        {servers.map(({ name, activity }) => (
          <div key={name} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
            <span className="min-w-0 flex-1 break-all font-medium">{name}</span>
            <span className="text-xs text-zinc-400">{activity?.calls ?? 0} calls</span>
            <span className={activity?.connected ? "text-emerald-400" : "text-zinc-400"}>
              {activity?.busy ? "Working" : activity?.connected ? "Connected" : "Idle"}
            </span>
          </div>
        ))}
      </div>
      {!events.length ? <p role="status" className="text-zinc-400">No activity yet. Check a connection in Installed to get started.</p> :
        <ol className="ui-surface-section divide-y divide-white/10 px-4">
          {events.map(({ server, at, operation, status }, index) => (
            <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-xs" key={index}>
              <time dateTime={at} className="tabular-nums text-zinc-400">{new Date(at).toLocaleTimeString()}</time>
              <span className="min-w-0 flex-1 break-all">{server}</span>
              <span className="text-zinc-400">{labels[operation]}</span>
              <span className={status === "failed" ? "text-amber-300" : "text-zinc-300"}>{status}</span>
            </li>
          ))}
        </ol>}
    </section>
  );
}
