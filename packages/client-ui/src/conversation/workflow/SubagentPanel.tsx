import { SectionHeading, summaryActionClass, summaryRowClass } from "../../workspace/SummaryRows.js";
import { cn } from "../../classnames.js";
import { ParentUpdates, SubagentReply } from "./SubagentReply.js";
import { CloudChildComposer } from "./CloudChildComposer.js";
import { CloudChildStop } from "./CloudChildStop.js";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { CurrentOperation, WorkspaceActivity } from "./WorkerWorkspaceActivity.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activityCounts, outcome } from "./SubagentActivity.js";
import { formatTurnDuration } from "./workflowPresentation.js";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

const providers = { native: "Native", codex: "Codex", opencode: "OpenCode" };

export function SubagentSummary({ dismiss }: { dismiss: () => void }) {
  const workspace = useSubagentWorkspace();
  if (!workspace?.agents.length) return null;
  const agents = workspace.agents;
  return (
    <section aria-label="Subagents">
      <SectionHeading>Subagents</SectionHeading>
      <button type="button" onClick={() => { dismiss(); workspace.open(null); }}
        className={cn(summaryRowClass, summaryActionClass, "gap-1 text-zinc-400")}>
        <span className="flex gap-1">{agents.slice(0, 3).map(agent =>
          <SubagentMark key={agent.id} name={agent.id} size={16} />)}</span>
        <span className="truncate tabular-nums">{activityCounts(agents).summary}</span>
      </button>
    </section>
  );
}

function latestPreview(agent: Subagent) {
  if (agent.replyPreview) return agent.replyPreview;
  const { replies, childTurnId } = agent.report;
  const answer = replies.findLast(reply => reply.childTurnId === childTurnId)?.text;
  return answer?.trimStart().split(/\r?\n/, 1)[0]?.trim();
}

function CurrentActivity({ agent }: { agent: Subagent }) {
  if (agent.stopping) return "Stopping…";
  if (agent.activeRequest) return agent.activeRequest === "approval" ? "Awaiting approval" : "Waiting for input";
  const operation = agent.report.inspections?.find(item => item.state === "running");
  if (!operation) return agent.report.cloudPreview ? "Writing reply" : "Working";
  return <CurrentOperation tool={operation.tool} />;
}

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

function Report({ reply }: { reply: Subagent["report"]["replies"][number] }) {
  const end = reply.settledAt ?? reply.createdAt;
  const duration = reply.startedAt && end && formatTurnDuration(reply.startedAt, end, Date.now());
  return (
    <div className="mb-5">
      {reply.cloudTask && (
        <details className="mb-3 text-sm text-zinc-400">
          <summary className="group/work flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 hover:text-zinc-200">
            {duration ? "Worked for " + duration : "Assignment"}
            <ChevronRight size={14} aria-hidden className="group-open/work:rotate-90" />
          </summary>
          <p className="mb-2 whitespace-pre-wrap text-xs">{reply.cloudTask}</p>
          <WorkspaceActivity inspections={reply.inspections} />
        </details>
      )}
      <SubagentReply text={reply.text} at={reply.createdAt} truncated={reply.truncated} />
    </div>
  );
}

function Replies({ agent }: { agent: Subagent }) {
  const { report } = agent;
  const current = report.replies.filter(reply => reply.childTurnId === report.childTurnId);
  const earlier = report.replies.filter(reply => reply.childTurnId !== report.childTurnId);
  const previousTurns = new Set([...(earlier.some(reply => !reply.childTurnId) ? [undefined] : []),
    ...(report.retiredChildTurnIds ?? []), ...earlier.map(reply => reply.childTurnId)]);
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
      {Array.from(previousTurns, turn => {
        const task = report.unsuccessfulTasks?.find(item => item.childTurnId === turn);
        const replies = earlier.filter(reply => reply.childTurnId === turn);
        if (!task && !replies.length) return null;
        return <details key={turn ?? "unscoped"} className="mb-4">
          <summary className="cursor-pointer text-xs text-zinc-400">
            Earlier assignment{task && (task.status === "failed" ? " · Failed" : " · Interrupted")}
          </summary>
          {task && <>
            <p className="my-2 whitespace-pre-wrap">{task.task}</p>
            <WorkspaceActivity inspections={task.inspections} />
          </>}
          {replies.map(reply => <Report key={reply.id} reply={reply} />)}
          {report.provider === "native" && <ParentUpdates reports={replies} />}
        </details>;
      })}
      {!current.length && report.cloudTask && <Assignment key={report.childTurnId} task={report.cloudTask} />}
      {current.length === 0 && <WorkspaceActivity inspections={report.inspections} />}
      {report.undeliveredMessages && (
        <p role="status" className="mb-3 text-xs text-zinc-400">
          {report.undeliveredMessages === 1 ? "One queued message was" : `${report.undeliveredMessages} queued messages were`} not applied before this worker stopped.
        </p>
      )}
      {report.parentEnded && <p className="mb-3 text-xs text-zinc-400">The parent run ended before a final status was reported.</p>}
      {current.map(reply => <Report key={reply.id} reply={reply} />)}
      {report.provider === "native" && <ParentUpdates reports={current} />}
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

function owns(parent: Subagent, child: Subagent) {
  const id = child.report.parentDelegationId;
  if (!id || !child.turnId) return false;
  return parent.localTurns
    ? parent.id === id && parent.localTurns.includes(child.turnId)
    : parent.delegationId === id && parent.turnId === child.turnId && parent.attemptId === child.attemptId;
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
      <h3 tabIndex={-1} ref={heading} className="sr-only">Subagents</h3>
      {!workspace?.agents.length && <p className="px-2 text-sm text-zinc-400">No subagents in this thread.</p>}
      {workspace && (["Active", "Done", "Failed", "Interrupted", "Parent ended", "Status unavailable"] as const).flatMap(group => {
        const agents = workspace.agents.filter(agent =>
          (agent.report.status === "completed" ? "Done" : agent.report.status === "working" ? "Active" : outcome(agent)) === group);
        if (!agents.length) return [];
        // Keep the same keyed button under one parent when its group changes.
        return [
          <h4 key={group} className="mb-2 mt-2 px-2 text-[13px] font-normal text-zinc-500">{group} · {agents.length}</h4>,
          ...agents.sort((a, b) => (Date.parse(b.report.lastObservedAt ?? "") || 0) - (Date.parse(a.report.lastObservedAt ?? "") || 0)).map(agent => {
            const preview = group === "Done" && latestPreview(agent);
            return <button type="button" key={agent.id} ref={previous.current === agent.id ? returning : undefined}
              onClick={() => workspace.open(agent.id)}
              className="flex w-full items-center min-h-16 gap-3 rounded-lg px-2 py-2 text-left text-[13px] leading-5 hover:bg-white/5 focus-visible:outline-2">
              <SubagentMark name={agent.id} size={23} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-normal">{agent.name}</span>
                  {group === "Active" ? (
                    <span className="shrink-0 text-xs text-zinc-400"><Elapsed agent={agent} visible={visible} /></span>
                  ) : <LastActivity at={agent.report.lastObservedAt} now={now} />}
                </span>
                {preview && <span className="mt-0.5 block truncate text-zinc-400">{preview}</span>}
                {group === "Active" && (
                  <span className="mt-0.5 flex items-center gap-1.5 text-zinc-400">
                    <CurrentActivity agent={agent} />
                  </span>
                )}
              </span>
            </button>;
          }),
        ];
      })}
    </div>
  );

  const { report } = current;
  const parent = workspace?.agents.find(agent => owns(agent, current));
  const children = workspace?.agents.filter(agent => owns(current, agent));
  // A local transcript publishes its own descendants while mounted. Preserve it
  // and its scroll position when navigating into a nested worker.
  const host = parent?.localTurns ? parent : current;
  const goBack = () => parent ? workspace?.open(parent.id) : workspace?.back();
  const effort = report.reportedReasoningEffort?.replace(/^./, char => char.toUpperCase());
  const model = [report.reportedModel, effort].filter(Boolean).join(" · ");
  return (
    <section key={host.id} className="flex h-full min-w-0 flex-col" aria-label="Subagent details"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        goBack();
      }}>
      <header className="max-h-[45%] overflow-auto border-b border-[var(--lc-color-border)] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <button type="button" aria-label={parent ? "Back to " + parent.name : "Back to subagents"} onClick={goBack}
            className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/5">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={22} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{current.name}</h3>
          {model && <span title={model} className="max-w-[42%] truncate text-xs text-zinc-400">{model}</span>}
          <CloudChildStop agent={current} />
          {current.stop && <button type="button" disabled={current.stopping} onClick={current.stop}
            aria-label={"Stop " + current.name}
            className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50">
            {current.stopping ? "Stopping…" : "Stop"}
          </button>}
        </div>
        {parent && <button type="button" className="ml-10 max-w-[80%] truncate text-xs text-zinc-400 hover:underline"
          onClick={goBack}>From {parent.name}</button>}
        {children?.map(child => <button key={child.id} type="button" onClick={() => workspace?.open(child.id)}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs hover:bg-white/5">
          <SubagentMark name={child.id} size={15} />
          <span className="truncate">{child.name}</span>
          <span className="ml-auto text-zinc-400">{outcome(child)}</span>
          <ChevronRight size={14} aria-hidden />
        </button>)}
      </header>
      <details className="max-h-[30%] space-y-1 overflow-auto px-4 pt-3 text-xs text-zinc-400 [overflow-wrap:anywhere]">
          <summary className="cursor-pointer hover:text-zinc-200">
            <span role="status"><span className="sr-only">{current.name} </span>{outcome(current)}</span>
            {" · "}{host.localTurns ? "Local" : report.cloudTask ? "Cloud" : providers[report.provider]}
            <Elapsed agent={current} visible={visible} separator />
          </summary>
          {report.reportedAgentRole && <p>Role · {report.reportedAgentRole}</p>}
          {report.reportedAgentPath && <p>{report.title}</p>}
      </details>
      {host.detail && visible && <div hidden={host !== current} className="min-h-0 flex-1 overflow-auto px-4 py-3">{host.detail}</div>}
      {!current.detail && <Replies key={current.id} agent={current} />}
      <CloudChildComposer agent={current} />
    </section>
  );
}
