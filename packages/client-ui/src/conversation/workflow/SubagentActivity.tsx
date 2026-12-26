import { useState } from "react";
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

export function activityCounts(agents: readonly Subagent[]) {
  const counts = { working: 0, completed: 0, failed: 0, interrupted: 0, unknown: 0 };
  for (const agent of agents) counts[agent.report.status]++;
  const summary = [
    counts.working && counts.working + " working",
    counts.completed && counts.completed + " done",
    counts.failed && counts.failed + " failed",
    counts.interrupted && counts.interrupted + " interrupted",
    counts.unknown && counts.unknown + " unavailable",
  ].filter(Boolean).join(" · ");
  return { ...counts, summary };
}

export function SubagentActivity({ agents }: { agents: readonly Subagent[] }) {
  const workspace = useSubagentWorkspace();
  const [expanded, setExpanded] = useState<boolean>();
  const counts = activityCounts(agents);
  const names = agents.length <= 2 ? agents.map(agent => agent.name).join(" and ") : agents.length + " subagents";
  const summary = counts.completed === agents.length ? names + " finished"
    : counts.working === agents.length ? names + " working" : counts.summary;
  const open = expanded ?? counts.working > 0;
  const rows = agents.flatMap(agent => {
    const { status, firstObservedAt, lastObservedAt } = agent.report;
    const start = { agent, label: "Started", time: firstObservedAt };
    const latest = { agent, label: outcome(agent), time: lastObservedAt };
    if (status === "unknown") return [latest];
    return status === "working" ? [start] : [start, latest];
  }).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));

  return (
    <div className="min-w-0" onFocusCapture={() => {
      if (open && expanded === undefined) setExpanded(true);
    }}>
      {agents.length > 1 && <button type="button" aria-expanded={open} onClick={() => setExpanded(!open)}
        className="flex min-h-9 max-w-full items-center gap-2 rounded-lg px-1.5 text-sm text-zinc-400 hover:bg-white/5 hover:text-zinc-200">
        <span className="flex -space-x-1">{agents.slice(0, 3).map(agent =>
          <SubagentMark key={agent.id} name={agent.id} size={17} />)}</span>
        <span role="status" className="truncate">{summary}</span>
        <ChevronRight aria-hidden size={14} className={open ? "shrink-0 rotate-90" : "shrink-0"} />
      </button>}
      {(agents.length === 1 || open) && <ol aria-label="Subagent activity" className="my-1 min-w-0 space-y-0.5 text-sm">
        {rows.map(({ agent, label, time }) => (
          <li key={agent.id + label}>
            <button type="button" aria-label={label + " · Open " + agent.name + " subagent"} onClick={() => workspace?.open(agent.id)} disabled={!workspace}
              className="group flex min-h-8 max-w-full items-center gap-2 rounded-lg px-1.5 text-left hover:bg-white/5 focus-visible:outline-2"
              title={time ? agent.name + " · " + new Date(time).toLocaleString() : agent.name}>
              <SubagentMark name={agent.id} size={17} />
              <span className={label === "Failed" ? "text-red-400" : "text-zinc-400"}>{label}</span>
              <span className="min-w-0 truncate font-medium">{agent.name}</span>
              {workspace && <ChevronRight size={14} aria-hidden className="shrink-0 text-zinc-500 group-hover:text-zinc-200" />}
            </button>
          </li>
        ))}
      </ol>}
    </div>
  );
}
