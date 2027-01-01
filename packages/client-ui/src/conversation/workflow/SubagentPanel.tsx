import { subagentState, subagentStates } from "@legioncode/sdk";
import { SectionHeading, summaryActionClass, summaryRowClass } from "../../workspace/SummaryRows.js";
import { cn } from "../../classnames.js";
import { useWorkerReplies } from "./useWorkerReplies.js";
import { WorkerUpdates, SubagentReply, WorkerReplyFooter } from "./SubagentReply.js";
import { CloudChildComposer } from "./CloudChildComposer.js";
import { CloudChildStop } from "./CloudChildStop.js";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { CurrentOperation, WorkspaceActivity } from "./WorkerWorkspaceActivity.js";
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { formatModelDisplayName } from "../../provider/modelDisplayName.js";
import { activityCounts, groupLabel, rosterSummary, outcome, SubagentActivity } from "./SubagentActivity.js";
import { formatTurnDuration } from "./workflowPresentation.js";
import { SubagentMark } from "./SubagentMark.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

const providerLabels = {
  native: "Native",
  codex: "Codex",
  opencode: "OpenCode",
  claude: "Claude",
  antigravity: "Antigravity",
  unknown: "Unknown",
} satisfies Record<Subagent["report"]["provider"], string>;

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
        <span className="truncate tabular-nums">{agents.some(agent => agent.localRoot) ? rosterSummary(agents) : activityCounts(agents).summary}</span>
      </button>
    </section>
  );
}

function latestPreview(agent: Subagent) {
  const { replies, childTurnId } = agent.report;
  const answer = replies.filter(reply => reply.childTurnId === childTurnId).at(-1)?.text;
  return answer?.trimStart().split(/\r?\n/, 1)[0]?.trim();
}

function CurrentActivity({ agent }: { agent: Subagent }) {
  if (agent.chat) return agent.chat.phase;
  if (agent.stopping) return "Stopping…";
  if (agent.activeRequest) return agent.activeRequest === "approval" ? "Awaiting approval" : "Waiting for input";
  const operation = agent.report.inspections?.find(item => item.state === "running");
  if (!operation) return agent.report.cloudPreview ? "Writing reply" : "Working";
  return <CurrentOperation tool={operation.tool} />;
}

// Only visible elapsed labels subscribe. One clock serves the whole directory.
const ticks = new Set<() => void>();
let clock: number | undefined;
let timestamp = Date.now();
function tick() {
  timestamp = Date.now();
  for (const listener of ticks) listener();
}
function syncClock() {
  window.clearInterval(clock);
  if (ticks.size && !document.hidden) {
    tick();
    clock = window.setInterval(tick, 1000);
  }
}
function subscribe(listener: () => void) {
  ticks.add(listener);
  if (ticks.size === 1) {
    document.addEventListener("visibilitychange", syncClock);
    syncClock();
  }
  return () => {
    ticks.delete(listener);
    if (!ticks.size) {
      document.removeEventListener("visibilitychange", syncClock);
      syncClock();
    }
  };
}
const snapshot = () => timestamp;
const inactive = () => () => {};

function Elapsed({ agent }: { agent: Subagent }) {
  const { firstObservedAt, lastObservedAt } = agent.report;
  const status = subagentState(agent);
  const running = status === "working";
  const now = useSyncExternalStore(running && firstObservedAt ? subscribe : inactive, snapshot, snapshot);
  if (!firstObservedAt || (!running && (!lastObservedAt ||
      !["completed", "failed", "interrupted", "stopped", "parent_ended"].includes(status)))) return null;
  const duration = formatTurnDuration(firstObservedAt, running ? null : lastObservedAt!, now);
  return <span className="tabular-nums"><span className="sr-only">Elapsed </span>{duration}</span>;
}

function Report({ report, replies, nested, current = false, turn }: {
  turn?: string;
  report: Subagent["report"];
  replies: Subagent["report"]["replies"];
  nested?: readonly Subagent[];
  current?: boolean;
}) {
  const latest = replies.at(-1);
  const inspections = current ? report.inspections ?? latest?.inspections : latest?.inspections;
  const start = latest?.startedAt ?? (current ? report.firstObservedAt : undefined);
  const end = latest?.settledAt ?? (current ? report.lastObservedAt : latest?.createdAt);
  const updates = report.sentMessages?.filter(item => item.childTurnId === (current ? report.childTurnId : turn));
  const task = current ? report.cloudTask : latest?.cloudTask;
  const activity = <>
    {nested?.length ? <SubagentActivity agents={nested} /> : null}
    <WorkerUpdates reports={updates} />
    <WorkspaceActivity inspections={inspections} />
  </>;
  const done = !current || report.status === "completed";
  const duration = done && start && end && formatTurnDuration(start, end, Date.now());
  return (
    <>
      {task && <p className="mb-2 whitespace-pre-wrap text-zinc-400">{task}</p>}
      {duration && (updates?.length || inspections?.length || nested?.length) ? (
        <details className="group/work mb-3 text-zinc-400">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 py-2 hover:text-zinc-200">
            Worked for {duration}
            <ChevronRight size={14} aria-hidden className="group-open/work:rotate-90" />
          </summary>
          {activity}
        </details>
      ) : activity}
      {replies.map(reply => <SubagentReply key={reply.id} text={reply.text} truncated={reply.truncated} />)}
    </>
  );
}

function PrivateReply({ text, truncated, unconfirmed }: { text: string; truncated: boolean | null; unconfirmed: boolean }) {
  return <article className="mb-4 last:mb-0">
    {unconfirmed && <p className="text-xs text-amber-200">Report delivery unconfirmed</p>}
    <p className="whitespace-pre-wrap">{text}</p>
    {truncated !== false && <p className="text-xs text-zinc-400">
      {truncated ? "Reply truncated" : "Reply may be incomplete"}
    </p>}
    <WorkerReplyFooter text={text} />
  </article>;
}

function Replies({ agent, nested }: { agent: Subagent; nested?: readonly Subagent[] }) {
  const { report } = agent;
  const { queued, applied, uncertain, cancelled } = report.delivery ?? (report.inboxReceipts ?? []).reduce(
    (counts, receipt) => {
      counts[receipt.state]++;
      return counts;
    }, { queued: 0, applied: 0, uncertain: 0, cancelled: 0 });
  const remaining = Math.max(0, (report.undeliveredMessages ?? 0) - uncertain - cancelled);
  const { saved, issue, retry, loading } = useWorkerReplies(agent);
  const answer = report.childTurnId && saved?.get(report.childTurnId);
  const current = report.replies.filter(reply => reply.childTurnId === report.childTurnId);
  const earlier = report.replies.filter(reply => reply.childTurnId !== report.childTurnId);
  const previousTurns = new Set<string | undefined>([
    ...(earlier.some(reply => !reply.childTurnId) ? [undefined] : []),
    ...(report.retiredChildTurnIds?.slice(-32) ?? []),
    ...(report.completedTasks ?? []).map(item => item.childTurnId),
    ...(report.unsuccessfulTasks ?? []).map(item => item.childTurnId),
    ...earlier.map(reply => reply.childTurnId),
  ]);
  previousTurns.delete(report.childTurnId);
  const container = useRef<HTMLDivElement>(null);
  const follow = useRef(report.status === "working");
  useLayoutEffect(() => {
    const node = container.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [report.replies, report.sentMessages, report.inspections, report.cloudPreview, report.childTurnId, saved]);
  return (
    <div ref={container} tabIndex={0} role="region" aria-label="Subagent replies"
      className="min-h-0 flex-1 overflow-y-auto px-[16px] pb-4 pt-3 text-[length:var(--lc-text-body)] leading-relaxed [overflow-wrap:anywhere]"
      onScroll={({ currentTarget: node }) => {
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
      }}>
      {report.omittedReplies ? <p className="mb-3 text-xs text-zinc-400">
        Showing the latest {report.replies.length} replies. {report.omittedReplies} earlier {report.omittedReplies === 1 ? "reply" : "replies"} omitted.
      </p> : null}
      {Array.from(previousTurns, turn => {
        const task = report.unsuccessfulTasks?.find(item => item.childTurnId === turn);
        const replies = earlier.filter(reply => reply.childTurnId === turn);
        const completed = report.completedTasks?.find(item => item.childTurnId === turn);
        const text = turn && saved?.get(turn);
        if (!task && !completed && !text && !replies.length) return null;
        const label = task ? task.status === "failed" ? "Failed" : "Interrupted" :
          completed ? "Completed" : "Reply";
        return <details key={JSON.stringify([turn])} className="mb-3">
          <summary className="cursor-pointer text-sm text-zinc-400">Earlier assignment · {label}</summary>
          {task && <p className="whitespace-pre-wrap">{task.task}</p>}
          {task?.undeliveredMessages ? <p>Message application unconfirmed · {task.undeliveredMessages}</p> : null}
          <WorkspaceActivity inspections={task?.inspections ?? completed?.inspections} />
          <Report report={report} replies={replies} turn={turn} />
          {text && <PrivateReply {...text} />}
        </details>;
      })}
      <Report report={report} replies={current} nested={nested} current />
      {answer && <PrivateReply {...answer} />}
      {answer && answer.unconfirmed && !report.attemptEnded && !issue &&
        <button type="button" className="text-xs underline" onClick={retry}>Refresh delivery status</button>}
      {loading && <p role="status" className="text-zinc-400">Loading worker replies…</p>}
      {issue && <p role="status" className="text-zinc-400">{issue}{" "}
        <button type="button" className="underline" onClick={retry}>Retry</button>
      </p>}
      {queued + applied > 0 && <p className="mb-3 text-xs text-zinc-400">
        Incoming messages · {queued} queued · {applied} applied
      </p>}
      {uncertain > 0 && (
        <p role="status" className="mb-3 text-xs text-amber-200">
          Message application unconfirmed · {uncertain}. Do not resend.
        </p>
      )}
      {cancelled > 0 && <p role="status" className="mb-3 text-xs text-zinc-400">
        Cancelled before dispatch · {cancelled}
      </p>}
      {remaining > 0 && (
        <p role="status" className="mb-3 text-xs text-zinc-400">
          {remaining === 1 ? "One queued message was" : `${remaining} queued messages were`} not applied before this worker stopped.
        </p>
      )}
      {report.parentEnded && <p className="mb-3 text-xs text-zinc-400">The parent run ended before a final status was reported.</p>}
      {report.cloudPreview ? (
        <p aria-busy="true" className="whitespace-pre-wrap">{report.cloudPreview}<span aria-hidden className="motion-safe:animate-pulse"> ▍</span></p>
      ) : !loading && !answer && !current.length && report.status !== "working" && !report.parentEnded && (
        <p role="status" className="text-zinc-400">{outcome(agent)}</p>
      )}
    </div>
  );
}

function LastActivity({ at }: { at?: string }) {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const date = new Date(at);
  return <time dateTime={at} title={date.toLocaleString()}
    className="ml-auto shrink-0 text-[length:var(--lc-text-meta)] text-zinc-500 tabular-nums">
    {date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
  </time>;
}

function parentIndex(agents: readonly Subagent[]) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const index = new Map<string, Subagent | null>();
  const key = (row: Subagent, kind: string, value: string) =>
    JSON.stringify([row.turnId, row.attemptId, row.report.provider, kind, value]);
  for (const agent of agents) {
    // An admitted review can reuse a provider path outside the worker tree.
    if (agent.chat || agent.localRoot || agent.report.reviewChild) continue;
    const add = (id: string) => index.set(id, index.has(id) ? null : agent);
    if (agent.delegationId) add(key(agent, "id", agent.delegationId));
    if (agent.report.reportedAgentPath) add(key(agent, "path", agent.report.reportedAgentPath));
  }
  const parents = new Map<Subagent, Subagent>();
  for (const child of agents) {
    if (child.chat || child.report.reviewChild) continue;
    if (child.localRoot) {
      const parent = child.parentId && byId.get(child.parentId);
      if (parent && parent.localRoot?.turnId === child.localRoot.turnId &&
          parent.localRoot.runAttemptId === child.localRoot.runAttemptId) parents.set(child, parent);
      continue;
    }
    const { parentDelegationId, reportedAgentPath, provider } = child.report;
    const path = provider === "codex" && reportedAgentPath?.slice(0, reportedAgentPath.lastIndexOf("/"));
    const parent = parentDelegationId ? index.get(key(child, "id", parentDelegationId)) :
      path && index.get(key(child, "path", path));
    if (parent) parents.set(child, parent);
  }
  // Resolve each edge once. A chain leading into a cycle is unsafe for Back.
  const valid = new Map<Subagent, boolean>();
  for (const agent of agents) {
    if (valid.has(agent)) continue;
    const chain = new Set<Subagent>();
    let row: Subagent | undefined = agent;
    while (row && !valid.has(row) && !chain.has(row)) {
      chain.add(row);
      row = parents.get(row);
    }
    const safe = !row || valid.get(row) === true;
    for (const member of chain) {
      valid.set(member, safe);
      if (!safe) parents.delete(member);
    }
  }
  return parents;
}

export function SubagentPanel({ visible }: { visible: boolean }) {
  const workspace = useSubagentWorkspace();
  const current = workspace?.agents.find(agent => agent.id === workspace.selected);
  const parents = useMemo(() => parentIndex(workspace?.agents ?? []), [workspace?.agents]);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const returning = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const target = !current && previous.current ? returning.current : heading.current;
    target?.focus();
    previous.current = current?.id;
  }, [visible, current?.id, workspace?.request]);

  if (!visible) return null;
  if (!current) return (
    <div className="h-full overflow-y-auto p-3">
      <h3 tabIndex={-1} ref={heading} className="sr-only">Subagents</h3>
      {!workspace?.agents.length && <p className="px-2 text-sm text-zinc-400">No subagents in this thread.</p>}
      {workspace && subagentStates.flatMap(group => {
        const agents = workspace.agents.filter(agent => subagentState(agent) === group);
        if (!agents.length) return [];
        // Keep the same keyed button under one parent when its group changes.
        return [
          <h4 key={group} className="mb-2 mt-2 px-2 text-base font-normal text-zinc-500">{groupLabel(group)} · {agents.length}</h4>,
          ...agents.map(agent => {
            const parent = parents.get(agent);
            const preview = agent.chat ? agent.chat.phase !== groupLabel(group) && agent.chat.phase : group === "completed" && latestPreview(agent);
            return <button type="button" key={agent.id} ref={previous.current === agent.id ? returning : undefined}
              onClick={() => workspace.open(agent.id)}
              className="flex w-full items-center min-h-[48px] gap-2 rounded-lg px-2 py-2 text-left text-base leading-5 hover:bg-white/5 focus-visible:outline-2">
              <SubagentMark name={agent.id} size={20} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-normal">{agent.name}{parent && <span className="text-zinc-500"> · via {parent.name}</span>}</span>
                  {group === "working" ? (
                    <span className="shrink-0 text-xs text-zinc-400"><Elapsed agent={agent} /></span>
                  ) : <LastActivity at={agent.report.lastObservedAt} />}
                </span>
                {agent.reportUnconfirmed && <span className="block text-xs text-amber-200">Report delivery unconfirmed</span>}
                {group !== "working" && preview && <span className="mt-0.5 block truncate text-zinc-400">{preview}</span>}
                {group === "working" && (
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
  const state = subagentState(current);
  const status = outcome(current);
  const approval = current.permissions?.find(permission => permission.review);
  const history = current.permissions?.filter(permission => !permission.active);
  const parent = parents.get(current);
  const children = workspace?.agents.filter(agent => parents.get(agent) === current);
  const goBack = () => parent ? workspace?.open(parent.id) : workspace?.back();
  const effort = report.reportedReasoningEffort?.replace(/^./, char => char.toUpperCase());
  const modelName = report.reportedModel && formatModelDisplayName({ id: report.reportedModel, name: "" });
  const model = [modelName, effort].filter(Boolean).join(" · ");
  return (
    <section key={current.id} className="flex h-full min-w-0 flex-col" aria-label="Subagent details"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        goBack();
      }}>
      <header className="shrink-0 border-b border-[var(--lc-color-border)] px-[16px] py-[4px]">
        <div className="flex items-center gap-2">
          <button type="button" aria-label={parent ? "Back to " + parent.name : "Back to subagents"} onClick={goBack}
            className="grid size-[32px] -ml-[4px] shrink-0 place-items-center rounded-lg hover:bg-white/5">
            <ArrowLeft size={16} />
          </button>
          <SubagentMark name={current.id} size={22} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-base font-normal focus:outline-none">{current.name}</h3>
          {model && <span title={model} className="max-w-[42%] truncate text-[length:var(--lc-text-meta)] text-zinc-500">{model}</span>}
          <CloudChildStop agent={current} />
          {current.stop && <button type="button" disabled={current.stopping} onClick={current.stop}
            aria-label={"Stop " + current.name}
            className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50">
            {current.stopping ? "Stopping…" : "Stop"}
          </button>}
        </div>
        <div role="status" className="flex items-center gap-2 pl-9 text-xs text-zinc-400">
          {state === "working" ? <CurrentActivity agent={current} /> : status}
          {state !== "working" && current.chat && current.chat.phase !== status && <> · {current.chat.phase}</>}
          {current.chat && <> · {providerLabels[report.provider]}</>}
          <Elapsed agent={current} />
          {current.reportUnconfirmed && <span className="text-amber-200">Report delivery unconfirmed</span>}
        </div>
      </header>
      {approval && <button type="button" onClick={approval.review}
        className="mx-4 my-2 self-start text-sm text-amber-200 underline">Review approval in parent</button>}
      {history?.length ? <details className="mx-4 mt-1 max-h-24 overflow-y-auto text-xs text-zinc-400">
        <summary className="cursor-pointer">Permission history · {history.length}</summary>
        {history.map(permission => <p key={permission.id}>
          {permission.state === "pending" ? "Last reported pending" : permission.state.replaceAll("_", " ")}
        </p>)}
      </details> : null}
      {current.detail && visible && <div className="min-h-0 flex-1 overflow-auto px-[16px] pb-4 pt-3">{current.detail}</div>}
      {!current.detail && <Replies key={current.id} agent={current} nested={children} />}
      {!current.chat && !current.localRoot && report.provider !== "native" &&
        <p className="shrink-0 px-4 pb-2 text-xs text-zinc-500">Read-only · {providerLabels[report.provider]}</p>}
      <CloudChildComposer agent={current} />
    </section>
  );
}
