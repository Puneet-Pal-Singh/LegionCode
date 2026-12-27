import { ArrowRight } from "lucide-react";
import { StartedChatLabel } from "../conversation/chat-message/StartedChatLabel.js";
import { useStartedChats } from "../conversation/hosted/StartedChatDirectory.js";
import { SubagentMark } from "../conversation/workflow/SubagentMark.js";
import { useTaskDirectory } from "../conversation/workflow/useTaskDirectory.js";
import { SectionHeading, summaryActionClass, summaryRowClass } from "./SummaryRows.js";

export function SummaryChats({ close }: { close: () => void }) {
  const chats = useStartedChats();
  return <>
    {chats.length > 0 && <section aria-label="Chats" className="@container">
      <SectionHeading>Chats</SectionHeading>
      <div className="max-h-60 overflow-y-auto overscroll-contain">
        {chats.map(chat => <button type="button" key={chat.location + chat.id}
          className={summaryRowClass + " " + summaryActionClass + " group/chat"}
          title={chat.title} onClick={() => { close(); chat.open(); }}>
          <StartedChatLabel title={chat.title} location={chat.location} phase={chat.phase} />
          <ArrowRight aria-hidden size="1em"
            className="shrink-0 opacity-0 motion-safe:transition-opacity group-hover/chat:opacity-100 group-focus-visible/chat:opacity-100 [@media(hover:none)]:opacity-100" />
        </button>)}
      </div>
    </section>}
    <SummarySubagents close={close} />
  </>;
}

function SummarySubagents({ close }: { close: () => void }) {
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
