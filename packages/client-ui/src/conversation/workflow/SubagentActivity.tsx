import { ChevronRight } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export function outcome({ report }: Subagent) {
  if (report.parentEnded) return "Parent ended";
  return {
    working: "Working", completed: "Completed", failed: "Failed",
    interrupted: "Interrupted", unknown: "Status unavailable",
  }[report.status];
}

export function SubagentActivity({ agents }: { agents: readonly Subagent[] }) {
  const workspace = useSubagentWorkspace();
  const rows = agents.flatMap(agent => {
    const { status, firstObservedAt, lastObservedAt } = agent.report;
    const start = { agent, label: "Started", time: firstObservedAt };
    const latest = { agent, label: outcome(agent), time: lastObservedAt };
    if (status === "unknown") return [latest];
    return status === "working" ? [start] : [start, latest];
  }).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));

  return (
    <ol aria-label="Subagent activity" className="my-1 min-w-0 space-y-0.5 text-sm">
      {rows.map(({ agent, label, time }) => (
        <li key={agent.id + label}>
          <button type="button" onClick={() => workspace?.open(agent.id)} disabled={!workspace}
            className="group flex min-h-8 max-w-full items-center gap-2 rounded-lg px-1.5 text-left hover:bg-white/5 focus-visible:outline-2"
            title={time ? agent.name + " · " + new Date(time).toLocaleString() : agent.name}>
            <SubagentMark name={agent.id} size={17} />
            <span className={label === "Failed" ? "text-red-400" : "text-zinc-400"}>{label}</span>
            <span className="min-w-0 truncate font-medium">{agent.name}</span>
            {workspace && <ChevronRight size={14} aria-hidden className="shrink-0 text-zinc-500 group-hover:text-zinc-200" />}
          </button>
        </li>
      ))}
    </ol>
  );
}
