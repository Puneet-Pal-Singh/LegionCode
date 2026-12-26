import { SubagentMark } from "../conversation/workflow/SubagentMark.js";
import { useTaskDirectory } from "../conversation/workflow/useTaskDirectory.js";
import { SectionHeading, summaryActionClass, summaryRowClass } from "./SummaryRows.js";

export function SummaryChats({ close }: { close: () => void }) {
  const { workspace, groups, tasks } = useTaskDirectory();
  if (!workspace || !tasks.length) return null;
  const counts = groups.map(({ name, rows }) =>
    rows.length + " " + (name === "Needs attention" && rows.length > 1 ? "need attention" : name.toLowerCase())).join(" · ");
  return <section aria-label="Subagents">
    <SectionHeading>Subagents</SectionHeading>
    <button type="button" aria-label={"Open subagents · " + counts}
      className={summaryRowClass + " " + summaryActionClass}
      onClick={() => { close(); workspace.open(null); }}>
      <span className="flex shrink-0 items-center gap-1">
        {tasks.slice(0, 4).map(task => <SubagentMark key={task.id} name={task.id} size={16} />)}
      </span>
      <span className="min-w-0 text-xs text-zinc-400">{counts}</span>
    </button>
  </section>;
}
