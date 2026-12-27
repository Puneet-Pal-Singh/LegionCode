import { MessageCircle } from "lucide-react";
import { useStartedChats } from "../conversation/hosted/StartedChatDirectory.js";
import { SubagentMark } from "../conversation/workflow/SubagentMark.js";
import { useTaskDirectory } from "../conversation/workflow/useTaskDirectory.js";
import { SectionHeading, summaryActionClass, summaryRowClass } from "./SummaryRows.js";

export function SummaryChats({ close }: { close: () => void }) {
  const chats = useStartedChats();
  return <>
    {chats.length > 0 && <section aria-label="Chats">
      <SectionHeading>Chats</SectionHeading>
      <div className="max-h-60 overflow-y-auto overscroll-contain">
        {chats.map(chat => <button type="button" key={chat.location + chat.id}
          className={summaryRowClass + " " + summaryActionClass}
          title={chat.title} onClick={() => { close(); chat.open(); }}>
          <MessageCircle aria-hidden size={15} className="shrink-0 text-[#71baff]" />
          <span dir="auto" className="min-w-0 flex-1 truncate">{chat.title}</span>
          <span className="shrink-0 text-xs text-zinc-400">{chat.location} · {chat.phase === "Completed" ? "Done" : chat.phase}</span>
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
