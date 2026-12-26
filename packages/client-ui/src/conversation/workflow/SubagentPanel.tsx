import { ChatMessage } from "../ChatMessage.js";
import { CloudChildComposer } from "./CloudChildComposer.js";
import { CloudChildStop } from "./CloudChildStop.js";
import { ArrowLeft, ChevronRight, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activityCounts, outcome } from "./SubagentActivity.js";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

const providers = { native: "Native", codex: "Codex", opencode: "OpenCode" };

export function SubagentSummary({ dismiss }: { dismiss: () => void }) {
  const workspace = useSubagentWorkspace();
  if (!workspace?.agents.length) return null;
  const agents = workspace.agents;
  return (
    <button type="button" onClick={() => { dismiss(); workspace.open(null); }}
      className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-xs hover:bg-white/5">
      <span className="flex -space-x-1">{agents.slice(0, 3).map(agent =>
        <SubagentMark key={agent.id} name={agent.id} size={16} />)}</span>
      <span>Subagents</span>
      <span className="ml-auto truncate text-zinc-400 tabular-nums">
        {activityCounts(agents).summary}
      </span>
      <ChevronRight size={14} aria-hidden />
    </button>
  );
}

const operations = { list_files: "List directory", glob: "Find files", read_file: "Read file", grep: "Search files" };

function Elapsed({ agent, visible, separator = false }: {
  agent: Subagent;
  visible: boolean;
  separator?: boolean;
}) {
  const { firstObservedAt, lastObservedAt, status } = agent.report;
  const running = status === "working";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running || !visible) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [running, visible]);

  if (!firstObservedAt || status === "unknown") return null;
  const end = running ? now : Date.parse(lastObservedAt ?? "");
  const seconds = Math.round((end - Date.parse(firstObservedAt)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const duration = seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
  return <span className="tabular-nums">{separator && " · "}<span className="sr-only">Elapsed </span>{duration}</span>;
}

function Assignment({ task }: { task: string }) {
  return (
    <details className="mb-2 text-xs text-zinc-400">
      <summary className="cursor-pointer hover:text-zinc-200">Assignment</summary>
      <p className="mt-2 whitespace-pre-wrap">{task}</p>
    </details>
  );
}

function Reply({ reply }: { reply: Subagent["report"]["replies"][number] }) {
  return (
    <article className="mb-4 last:mb-0">
      <ChatMessage message={{ id: reply.id, role: "assistant", content: reply.text }}
        metadata={reply.createdAt ? { modeLabel: "", timeLabel: new Date(reply.createdAt).toLocaleTimeString() } : undefined} />
      {reply.truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
    </article>
  );
}

function Replies({ agent }: { agent: Subagent }) {
  const { report } = agent;
  const historical = (reply: typeof report.replies[number]) =>
    Boolean(report.cloudTask && reply.childTurnId && reply.childTurnId !== report.childTurnId);
  const earlier = report.replies.filter(historical);
  const current = earlier.length ? report.replies.filter(reply => !historical(reply)) : report.replies;
  const container = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const node = container.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [report.replies, report.inspections, report.cloudPreview, report.childTurnId]);
  return (
    <div ref={container} tabIndex={0} role="region" aria-label="Subagent replies"
      className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-6 [overflow-wrap:anywhere]"
      onScroll={({ currentTarget: node }) => {
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
      }}>
      {report.omittedReplies ? <p className="mb-3 text-xs text-zinc-400">
        Showing the latest {report.replies.length} replies. {report.omittedReplies} earlier {report.omittedReplies === 1 ? "reply" : "replies"} omitted.
      </p> : null}
      {earlier.map(reply => (
        <div key={reply.id} className="mb-4">
          {reply.cloudTask && <Assignment task={reply.cloudTask} />}
          <Reply reply={reply} />
        </div>
      ))}
      {report.cloudTask && <Assignment task={report.cloudTask} />}
      {Boolean(report.inspections?.length) && (
        <ol aria-label="Workspace activity" className="mb-3 space-y-1 border-l border-[var(--lc-color-border)] pl-3 text-xs text-zinc-400">
          {report.inspections?.map(item => (
            <li key={item.id} className="flex items-center gap-2 py-1">
              {item.state === "running" && <LoaderCircle size={13} aria-hidden className="motion-safe:animate-spin" />}
              {operations[item.tool]}
              <span className="ml-auto capitalize">{item.state}</span>
            </li>
          ))}
        </ol>
      )}
      {report.parentEnded && <p className="mb-3 text-xs text-zinc-400">The parent run ended before a final status was reported.</p>}
      {current.map(reply => <Reply key={reply.id} reply={reply} />)}
      {report.cloudPreview ? (
        <p aria-busy="true" className="whitespace-pre-wrap">{report.cloudPreview}<span aria-hidden className="motion-safe:animate-pulse"> ▍</span></p>
      ) : !current.length && (
        <p className="text-zinc-400">{report.status === "working" ? "Waiting for a reply…" : "No reply reported."}</p>
      )}
    </div>
  );
}

function LastActivity({ at, now }: { at?: string; now: number }) {
  if (!at) return null;
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes)) return null;
  const label = minutes < 1 ? "just now" : minutes < 60 ? minutes + "m ago"
    : minutes < 1440 ? Math.floor(minutes / 60) + "h ago" : Math.floor(minutes / 1440) + "d ago";
  return <time dateTime={at} title={new Date(at).toLocaleString()}
    className="ml-auto shrink-0 text-xs text-zinc-400 tabular-nums">{label}</time>;
}

export function SubagentPanel({ visible }: { visible: boolean }) {
  const workspace = useSubagentWorkspace();
  const current = workspace?.agents.find(agent => agent.id === workspace.selected);
  const [now, setNow] = useState(Date.now);
  const showDirectory = visible && !current && Boolean(workspace?.agents.length);
  useEffect(() => {
    if (!showDirectory) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, [showDirectory]);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const returning = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const target = !current && previous.current ? returning.current : heading.current;
    target?.focus();
    previous.current = current?.id;
  }, [visible, current?.id, workspace?.request]);

  if (!current) return (
    <div className="h-full overflow-y-auto p-3">
      <h3 tabIndex={-1} ref={heading} className="px-2 py-3 text-sm font-medium">Subagents</h3>
      {!workspace?.agents.length && <p className="px-2 text-sm text-zinc-400">No subagents in this thread.</p>}
      {workspace && (["Working", "Done", "Failed", "Interrupted", "Parent ended", "Status unavailable"] as const).flatMap(group => {
        const agents = workspace.agents.filter(agent =>
          (agent.report.status === "completed" ? "Done" : outcome(agent)) === group);
        if (!agents.length) return [];
        // Keep the same keyed button under one parent when its group changes.
        return [
          <h4 key={group} className="mt-3 px-2 py-1 text-xs font-medium text-zinc-400">{group} · {agents.length}</h4>,
          ...agents.map(agent => {
            return <button type="button" key={agent.id} ref={previous.current === agent.id ? returning : undefined}
              onClick={() => workspace.open(agent.id)}
              className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-white/5 focus-visible:outline-2">
              <SubagentMark name={agent.id} size={23} />
              <span className="truncate text-sm font-medium">{agent.name}</span>
              <LastActivity at={agent.report.lastObservedAt} now={now} />
            </button>;
          }),
        ];
      })}
    </div>
  );

  const { report } = current;
  return (
    <section className="flex h-full min-w-0 flex-col" aria-label="Subagent details"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        workspace?.back();
      }}>
      <header className="max-h-[45%] overflow-auto border-b border-[var(--lc-color-border)] p-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Back to subagents" onClick={workspace?.back}
            className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/5">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={22} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{current.name}</h3>
          <CloudChildStop key={current.id} agent={current} />
          {current.stop && <button type="button" disabled={current.stopping} onClick={current.stop}
            aria-label={"Stop " + current.name}
            className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50">
            {current.stopping ? "Stopping…" : "Stop"}
          </button>}
        </div>
        <details key={current.id} className="mt-1 space-y-1 px-2 text-xs text-zinc-400 [overflow-wrap:anywhere]">
          <summary className="cursor-pointer hover:text-zinc-200">
            <span role="status"><span className="sr-only">{current.name} </span>{outcome(current)}</span>
            {" · "}{report.cloudTask ? "Cloud" : providers[report.provider]}
            <Elapsed agent={current} visible={visible} separator />
          </summary>
          {report.reportedAgentRole && <p>Role · {report.reportedAgentRole}</p>}
          <p>Model · {report.reportedModel ?? "Not reported"} {report.reportedReasoningEffort}</p>
          {report.reportedAgentPath && <p>{report.title}</p>}
        </details>
      </header>
      {current.detail
        ? visible && <div key={current.id} className="min-h-0 flex-1 overflow-auto px-4 py-3">{current.detail}</div>
        : <Replies key={current.id} agent={current} />}
      <CloudChildComposer key={"composer-" + current.id} agent={current} />
    </section>
  );
}
