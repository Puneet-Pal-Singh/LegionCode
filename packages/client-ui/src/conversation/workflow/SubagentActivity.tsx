import { useId, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, Square } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { type Subagent, useSubagentWorkspace } from "./SubagentWorkspace.js";

export const statusLabels = {
  working: "started working", completed: "finished", failed: "failed",
  interrupted: "stopped", unknown: "status unavailable",
};

function describe(agents: readonly Subagent[]) {
  if (agents.length > 4) return Object.entries(statusLabels).flatMap(([status, label]) => {
    const count = agents.filter((agent) => agent.status === status).length;
    return count ? [count + " " + (status === "working" ? "working" : label)] : [];
  }).join(", ");
  const states = new Set(agents.map((agent) => agent.status));
  return [...states].map((status) => {
    const names = agents.filter((agent) => agent.status === status).map((agent) => agent.title);
    return new Intl.ListFormat("en").format(names) + " " + statusLabels[status];
  }).join(", ");
}

export function AgentMarks({ agents, limit }: { agents: readonly Subagent[]; limit: number }) {
  return <span className="inline-flex shrink-0 items-center gap-0.5">
    {agents.slice(0, limit).map((agent) => <SubagentMark key={agent.id} name={agent.id} />)}
  </span>;
}

export function StopSubagent({ agent }: { agent: Subagent }) {
  if (!agent.stop || agent.status !== "working") return null;
  return <button type="button" aria-label={"Stop " + agent.title} title={agent.stopping ? "Stopping…" : "Stop " + agent.title}
    className="grid size-7 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-50"
    disabled={agent.stopping} onClick={agent.stop}><Square size={10} fill="currentColor" /></button>;
}

export function SubagentActivity({ agents }: { agents: readonly Subagent[] }) {
  const workspace = useSubagentWorkspace();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!agents.length) return null;
  const summary = describe(agents);
  const inline = !workspace && agents.find((agent) => agent.id === selected);
  const events = agents.flatMap((agent) => {
    const last = { agent, time: agent.ended ?? agent.started, status: agent.status };
    return agent.ended && agent.started && agent.started !== agent.ended && agent.status !== "working"
      ? [{ agent, time: agent.started, status: "working" as const }, last] : [last];
  }).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
  return (
    <section className="min-w-0 text-sm leading-5 text-zinc-400" aria-label="Subagents"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded || event.defaultPrevented) return;
        event.stopPropagation();
        if (inline) setSelected(null);
        else setExpanded(false);
        trigger.current?.focus();
      }}>
      <button type="button" ref={trigger} aria-label={summary} aria-expanded={expanded} aria-controls={id}
        className="flex min-h-6 max-w-full items-center gap-1 rounded py-0.5 text-left hover:text-zinc-200 focus-visible:outline-2"
        title={summary} onClick={() => setExpanded(!expanded)}>
        <AgentMarks agents={agents} limit={3} />
        <span className="ml-1 line-clamp-2 min-w-0 [overflow-wrap:anywhere]" role="status">{summary}</span>
        {expanded ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
      </button>
      <div id={id} hidden={!expanded} className="ml-2 mt-2 border-l border-[var(--lc-color-border)] pl-4">
        {events.map(({ agent, status }) => (
          <div key={agent.id + status} className="flex items-center gap-1">
            <button type="button" aria-label={"Open " + agent.title + " subagent, " + statusLabels[status]}
              className="flex min-h-8 min-w-0 items-center gap-2 rounded text-left hover:text-zinc-100"
              onClick={() => workspace ? workspace.open(agent.id) : setSelected(agent.id)}>
              <SubagentMark name={agent.id} size={15} />
              <span className="truncate">{agent.title} {statusLabels[status]}</span>
            </button>
            {status === "working" ? <StopSubagent agent={agent} /> : null}
          </div>
        ))}
        {inline ? <>
          <button type="button" className="my-2 flex items-center gap-2 hover:text-white" onClick={() => setSelected(null)}>
            <ArrowLeft size={14} />Back to subagents
          </button>
          {inline.detail}
        </> : null}
      </div>
    </section>
  );
}
