import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SubagentMark } from "./SubagentMark.js";
import type { Subagent } from "./SubagentWorkspace.js";
import { useTaskDirectory, type Task } from "./useTaskDirectory.js";

function Replies({ agent }: { agent: Subagent }) {
  const { report } = agent;
  const container = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const node = container.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [report.replies]);
  return (
    <div ref={container} tabIndex={0} role="region" aria-label="Subagent replies"
      className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-6 [overflow-wrap:anywhere]"
      onScroll={({ currentTarget: node }) => {
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
      }}>
      {report.parentEnded && <p className="mb-3 text-xs text-zinc-400">The parent run ended before a final status was reported.</p>}
      {report.replies.length ? report.replies.map(reply => (
        <article key={reply.id} className="border-b border-[var(--lc-color-border)] py-3 first:pt-0 last:border-0">
          <p className="whitespace-pre-wrap">{reply.text}</p>
          {reply.truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
        </article>
      )) : <p className="text-zinc-400">{report.status === "working" ? "Waiting for a reply…" : "No reply reported."}</p>}
    </div>
  );
}

function ChildReply({ task }: { task: Task }) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  // The key binds the reader to a single grant and terminal turn. Parent
  // renders recreate callbacks and must not cancel a pending history read.
  const [read] = useState(() => task.readAnswer);
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    void read(controller.signal).then(answer => {
      if (!controller.signal.aborted) setText(answer ?? "");
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [read]);
  const answer = read ? text : task.preview;
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 text-sm leading-6">
    <p className="mb-4 text-xs text-zinc-400" role="status">{task.status}</p>
    {answer ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{answer}</p> :
      <p className="text-zinc-400">{failed ? "Couldn’t read the saved answer." :
        read && text === undefined ? "Loading answer…" : "Open the chat for its full history."}</p>}
    <button type="button" className="mt-4 inline-flex items-center gap-1 text-sky-300 hover:underline"
      onClick={task.open}>Open chat <ArrowUpRight size={14} aria-hidden /></button>
  </div>;
}

function age(timestamp: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60000));
  if (!Number.isFinite(minutes)) return "";
  if (!minutes) return "now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
}

export function SubagentPanel({ visible }: { visible: boolean }) {
  const { workspace, tasks, groups } = useTaskDirectory();
  const current = tasks.find(task => task.id === workspace?.selected);
  const [more, setMore] = useState<ReadonlySet<string>>(new Set());
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const returning = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const target = !current && previous.current ? returning.current ?? heading.current : heading.current;
    target?.focus();
    previous.current = current?.id;
  }, [visible, current?.id, workspace?.request]);

  if (!current) return (
    <div className="h-full overflow-y-auto px-3 py-2">
      <h3 tabIndex={-1} ref={heading} className="sr-only">Subagents</h3>
      {!tasks.length && <p className="px-2 py-3 text-sm text-zinc-400">No subagents in this thread.</p>}
      {groups.map(({ name, rows }) => (
        <section key={name} aria-label={name}>
          <h4 className="px-2 py-3 text-xs font-medium text-zinc-400">{name} · {rows.length}</h4>
          {rows.slice(0, more.has(name) ? rows.length : 10).map(task => (
            <button type="button" key={task.id} ref={previous.current === task.id ? returning : undefined}
              onClick={() => workspace?.open(task.id)} title={task.name + " · " + task.location}
              className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-white/5 focus-visible:outline-2">
              <SubagentMark name={task.id} size={23} />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span dir="auto" className="truncate text-sm">{task.name}</span>
                  <time dateTime={task.updatedAt} className="shrink-0 text-xs text-zinc-500">{age(task.updatedAt)}</time>
                </span>
                <span dir="auto" className="block truncate text-xs text-zinc-400">
                  {task.preview?.trim() || task.location + " · " + task.status}
                </span>
              </span>
            </button>
          ))}
          {rows.length > 10 && !more.has(name) && <button type="button" className="py-2 pl-11 text-xs text-zinc-400 hover:text-white"
            onClick={() => setMore(old => new Set(old).add(name))}>Show {rows.length - 10} more</button>}
        </section>
      ))}
    </div>
  );

  const report = current.agent?.report;
  return (
    <section className="flex h-full min-w-0 flex-col" aria-label="Subagent details"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        workspace?.back();
      }}>
      <header className="border-b border-[var(--lc-color-border)] p-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Back to subagents" onClick={workspace?.back}
            className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/5">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={22} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 truncate text-sm font-medium" title={current.name}>{current.name}</h3>
          <span className="ml-auto max-w-[45%] truncate text-xs text-zinc-400">
            {[report?.reportedModel || current.location, report?.reportedReasoningEffort].filter(Boolean).join(" · ")}
          </span>
        </div>
        {report && <div className="mt-2 space-y-1 px-2 text-xs text-zinc-400 [overflow-wrap:anywhere]">
          <p role="status">{current.status} · {current.location}</p>
          {report.omittedReplyCount > 0 && <p>Showing the latest {report.replies.length} replies. {report.omittedReplyCount} omitted.</p>}
          {report.reportedAgentPath && <p>{report.title}</p>}
        </div>}
      </header>
      {current.agent ? <Replies key={current.id} agent={current.agent} /> :
        <ChildReply key={JSON.stringify([current.id, current.answerKey])} task={current} />}
    </section>
  );
}
