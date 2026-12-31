import { linkedChatPresentation, subagentCounts, subagentState, subagentStates, type SubagentState } from "@legioncode/sdk";
import { cn } from "../../classnames.js";
import { WORKFLOW_CADENCE, WORKFLOW_RAIL } from "./workflowPresentation.js";
import { useId, useState } from "react";
import { ChevronRight, MessageCircle } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { useOpenWorker, type Subagent } from "./SubagentWorkspace.js";

export function outcome(agent: Subagent) {
  const state = subagentState(agent);
  return state === "parent_ended" ? "Parent ended" : linkedChatPresentation(state).phase;
}

export function groupLabel(state: SubagentState) {
  switch (state) {
    case "working": return "Active";
    case "completed": return "Done";
    case "parent_ended": return "Parent ended";
    default: return linkedChatPresentation(state).phase;
  }
}

export function rosterSummary(agents: readonly Subagent[]) {
  const { total, active } = subagentCounts(agents);
  const detail = agents.some(agent => agent.chat || agent.activeRequest || agent.stopping || agent.report.status === "queued")
    ? activityCounts(agents).summary : active + " active";
  return total + (total === 1 ? " subagent" : " subagents") + " · " + detail;
}

export function activityCounts(agents: readonly Subagent[]) {
  const { byState } = subagentCounts(agents);
  const summary = subagentStates.flatMap(state => {
    const count = byState.get(state);
    const label = state === "working" ? "working" : state === "unknown" ? "unavailable" : groupLabel(state).toLowerCase();
    return count ? [count + " " + label] : [];
  }).join(" · ");
  return { byState, summary };
}

const verbs = {
  queued: "is queued", working: "started working", completed: "finished", interrupted: "was interrupted",
  failed: "failed", unknown: "status unavailable",
};

function summaryFor(agents: readonly Subagent[]) {
  if (agents.some(agent => agent.localRoot && !agent.parentId)) return rosterSummary(agents);
  if (agents.length > 3) return activityCounts(agents).summary;
  const groups = new Map<string, string[]>();
  for (const agent of agents) {
    const { name, report } = agent;
    const last = report.activity?.at(-1);
    const verb = agent.chat || agent.activeRequest || agent.stopping || report.parentEnded || report.attemptEnded
      ? "· " + outcome(agent) : report.status === "working" && (last?.kind === "followup" || last?.kind === "message")
      ? "updated" : verbs[report.status];
    const names = groups.get(verb) ?? [];
    names.push(name);
    groups.set(verb, names);
  }
  return [...groups].map(([verb, names]) => {
    const subject = names.length === 3 ? names[0] + ", " + names[1] + " and " + names[2] : names.join(" and ");
    return subject + " " + (names.length > 1 && verb === verbs.interrupted ? "were interrupted" : verb);
  }).join(", ");
}

type ActivityRow = {
  agent: Subagent;
  key: string;
  label: string;
  time: string | undefined;
  sequence: number | undefined;
  message: boolean;
  failed: boolean;
  unconfirmed?: boolean;
};

function timeline(agents: readonly Subagent[]) {
  return agents.flatMap<ActivityRow>(agent => {
    const { report, name } = agent;
    if (agent.chat || !report.activity?.length) return [{
      agent, label: name + " · " + outcome(agent), time: report.lastObservedAt,
      key: agent.id, message: false, failed: subagentState(agent) === "failed", sequence: undefined,
    }];
    const rows: ActivityRow[] = report.activity.map(({ kind, at, sequence, count }, index, events) => ({
      agent, time: at, key: JSON.stringify([agent.id, sequence ?? index]), sequence,
      unconfirmed: kind === "completed" && agent.reportUnconfirmed && index === events.length - 1,
      message: kind === "message" || kind === "followup", failed: kind === "failed",
      label: kind === "message" ? name + (count && count > 1 ? " applied " + count + " messages" : " applied a message")
        : kind === "followup" ? name + " resumed working"
        : kind === "interrupted" && report.parentEnded && index === events.length - 1 ? name + " · parent ended"
        : name + " " + (kind === "started" ? verbs.working : verbs[kind]),
    }));
    if (report.status === "queued") rows.push({
      agent, label: name + " · " + outcome(agent), time: report.lastObservedAt,
      key: agent.id, message: false, failed: false, sequence: undefined,
    });
    return rows;
  }).sort((a, b) => a.sequence !== undefined && b.sequence !== undefined
    ? a.sequence - b.sequence : (a.time ? Date.parse(a.time) : 0) - (b.time ? Date.parse(b.time) : 0));
}

export function SubagentActivity({ agents }: { agents: readonly Subagent[] }) {
  const openWorker = useOpenWorker();
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}
        className={cn(WORKFLOW_CADENCE, "group flex max-w-full items-center gap-2.5 rounded-lg text-left text-zinc-400 hover:text-zinc-100 focus-visible:outline-2")}>
        <span className="flex shrink-0 gap-0.5">{agents.slice(0, 3).map(agent =>
          <SubagentMark key={agent.id} name={agent.id} />)}</span>
        <span role="status" className="truncate">{summaryFor(agents)}</span>
        <ChevronRight aria-hidden size={14} className={open ? "shrink-0 rotate-90" : "shrink-0 opacity-60 group-hover:opacity-100"} />
      </button>
      <ol id={listId} hidden={!open} aria-label="Subagent activity"
        className={cn(WORKFLOW_RAIL, "mb-2 mt-1 space-y-1")}>
        {open && agents.some(agent => agent.report.activityTruncated) &&
          <li className="px-1.5 text-xs text-zinc-400">Earlier activity omitted</li>}
        {open && timeline(agents).map(({ agent, key, label, time, message, failed, unconfirmed }) => (
          <li key={key}>
            <button type="button" aria-label={label + " · Open " + agent.name + " subagent"}
              onClick={() => openWorker?.(agent.id)} disabled={!openWorker}
              className={cn(WORKFLOW_CADENCE, "flex max-w-full items-center gap-2.5 rounded-lg text-left text-zinc-400 hover:bg-white/5 hover:text-zinc-100 focus-visible:outline-2")}
              title={unconfirmed ? label + " · Report delivery unconfirmed" : time ? label + " · " + new Date(time).toLocaleString() : label}>
              {message ? <MessageCircle aria-hidden size={16} className="shrink-0" /> : <SubagentMark name={agent.id} />}
              <span className={failed ? "truncate text-red-400" : "truncate"}>{label}{unconfirmed && " · Report delivery unconfirmed"}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
