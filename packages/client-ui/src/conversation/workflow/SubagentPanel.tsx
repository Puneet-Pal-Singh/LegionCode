import { ArrowLeft } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { AgentMarks, statusLabels, StopSubagent } from "./SubagentActivity.js";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";
import { useWorkflowClock } from "./workflowPresentation.js";

export function SubagentSummary({ dismiss }: { dismiss: () => void }) {
  const workspace = useSubagentWorkspace();
  if (!workspace?.agents.length) return null;
  const active = workspace.agents.filter((agent) => agent.status === "working");
  const done = workspace.agents.filter((agent) => agent.status === "completed").length;
  const other = (["failed", "interrupted", "unknown"] as const).flatMap((status) => {
    const count = workspace.agents.filter((agent) => agent.status === status).length;
    return count ? [count + " " + statusLabels[status]] : [];
  });
  return (
    <button type="button" onClick={() => { dismiss(); workspace.open(null); }}
      aria-label={["Open subagents", active.length && active.length + " working", done && done + " done", ...other]
        .filter(Boolean).join(", ")}
      className="flex min-h-8 w-full items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/5 hover:text-white">
      <AgentMarks agents={active.length ? active : workspace.agents} limit={4} />
      <span className="flex flex-1 flex-wrap items-center gap-1.5 text-left tabular-nums" role="status">
        {active.length > 0 && <span className="text-zinc-100">{active.length} working</span>}
        {done > 0 && <span className={active.length ? "ml-auto text-zinc-400" : ""}>{done} done</span>}
        {other.length > 0 && <span className="ml-auto text-amber-300">{other.join(" · ")}</span>}
      </span>
    </button>
  );
}

function age(agent: Subagent, now: number) {
  const live = agent.status === "working";
  const date = live ? agent.started : agent.ended ?? agent.started;
  if (!date) return null;
  const seconds = Math.max(0, Math.floor((now - Date.parse(date)) / 1000));
  if (!Number.isFinite(seconds)) return null;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const elapsed = hours ? hours + "h " + minutes % 60 + "m" :
    minutes ? minutes + "m " + seconds % 60 + "s" : seconds + "s";
  const relative = seconds < 60 ? "just now" : minutes < 60 ? minutes + "m ago" :
    hours < 24 ? hours + "h ago" : hours < 168 ? Math.floor(hours / 24) + "d ago" :
    Math.floor(hours / 168) + "w ago";
  return <time className="ml-auto shrink-0 text-xs tabular-nums text-zinc-500" dateTime={date}
    title={new Date(date).toLocaleString()}>{live ? elapsed : relative}</time>;
}

function Conversation({ agent, visible }: { agent: Subagent; visible: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const area = viewport.current;
    const messages = content.current;
    if (!visible || !area || !messages) return;
    const scrollToLatest = () => {
      if (follow.current) area.scrollTop = area.scrollHeight;
    };
    const resize = new ResizeObserver(scrollToLatest);
    resize.observe(messages);
    resize.observe(area);
    scrollToLatest();
    return () => resize.disconnect();
  }, [visible]);

  return (
    <div ref={viewport} className="min-h-0 flex-1 overflow-y-auto" onScroll={(event) => {
      const area = event.currentTarget;
      follow.current = area.scrollHeight - area.clientHeight - area.scrollTop < 40;
    }}>
      <div ref={content} className="mx-auto max-w-4xl px-5 py-4">{agent.detail}</div>
    </div>
  );
}

export function SubagentPanel({ visible }: { visible: boolean }) {
  const workspace = useSubagentWorkspace();
  const agents = workspace?.agents ?? [];
  const active = agents.filter((agent) => agent.status === "working");
  const done = agents.filter((agent) => agent.status === "completed");
  const other = agents.filter((agent) => agent.status !== "working" && agent.status !== "completed");
  const current = agents.find((agent) => agent.id === workspace?.selected);
  const [more, setMore] = useState(false);
  const now = useWorkflowClock(!visible || !!current || !agents.length, active.length ? 1_000 : 60_000);
  const heading = useRef<HTMLHeadingElement>(null);
  const lastId = useRef<string | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const beyondLimit = current && done.indexOf(current) >= 10;
  useLayoutEffect(() => {
    if (beyondLimit) setMore(true);
  }, [beyondLimit]);
  useLayoutEffect(() => {
    if (!visible || !workspace?.request) return;
    const row = !current && lastId.current ? rows.current.get(lastId.current) : null;
    lastId.current = current?.id ?? null;
    if (row) row.focus();
    else heading.current?.focus({ preventScroll: true });
  }, [visible, current?.id, workspace?.request]);
  function section(title: string, list: readonly Subagent[], limit = list.length) {
    return (
      <section aria-label={title} className="space-y-2">
        <h4 className="px-2 text-xs font-normal text-zinc-400">{title} · {list.length}</h4>
        {!list.length && <p className="px-2 py-1 text-xs text-zinc-500">No active subagents</p>}
        <div>
          {list.slice(0, limit).map((agent) => (
            <div className="flex items-center gap-1" key={agent.id}>
              <button type="button" onClick={() => workspace?.open(agent.id)}
                ref={(node) => {
                  if (node) rows.current.set(agent.id, node);
                  else rows.current.delete(agent.id);
                }}
                className="flex min-h-12 min-w-0 flex-1 items-start gap-3 rounded-xl px-2 py-3 text-left text-sm hover:bg-white/[0.045]">
                <SubagentMark name={agent.id} size={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate leading-6 text-zinc-100" title={agent.title}>{agent.title}</span>
                  {agent.status !== "completed" && <span className="mt-1 block text-xs text-zinc-400">
                    {agent.status === "working" ? agent.stopping ? "Stopping…" : "Working" : statusLabels[agent.status]}
                  </span>}
                </span>
                <span className="leading-6">{age(agent, now)}</span>
              </button>
              <StopSubagent agent={agent} />
            </div>
          ))}
        </div>
        {list.length > limit && <button type="button" className="ml-11 text-xs text-zinc-400 hover:text-white"
          onClick={() => setMore(true)}>Show {list.length - limit} more</button>}
      </section>
    );
  }

  const model = [current?.model, current?.effort?.replace(/^./, (s) => s.toUpperCase())].filter(Boolean).join(" · ");
  return (
    <div className="flex h-full min-w-0 flex-col" onKeyDown={(event) => {
      if (event.key === "Escape" && current && !event.defaultPrevented) {
        event.stopPropagation();
        workspace?.back();
      }
    }}>
      <div hidden={!!current} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-7 px-4 py-6">
          {!current && <h3 className="sr-only" tabIndex={-1} ref={heading}>Subagents</h3>}
          {section("Active", active)}
          {other.length > 0 && section("Other outcomes", other)}
          {done.length > 0 && section("Done", done, more ? done.length : 10)}
        </div>
      </div>
      {current && <>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--lc-color-border)] px-3">
          <button type="button" aria-label="Back to subagents" title="Back to subagents" onClick={workspace?.back}
            className="grid size-7 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-white/5 hover:text-white">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={23} />
          <h3 tabIndex={-1} ref={heading} title={current.title}
            className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100 outline-none">{current.title}</h3>
          {model && <span title={model} className="max-w-[42%] truncate text-xs text-zinc-400">{model}</span>}
          <StopSubagent agent={current} />
        </header>
        <Conversation key={current.id} agent={current} visible={visible} />
      </>}
    </div>
  );
}
