import { LOCAL_SUBAGENT_ROLES, SteerTurnCommandSchema } from "@repo/platform-protocol";
import { useCallback, useLayoutEffect, useMemo, type ReactNode, useRef, useState } from "react";
import {
  applyConversationLifecycleEvent, applyConversationLifecycleRecovery, createLifecycleProjection,
  createLocalSubagentGraphReadOwner, followLocalSubagentGraph, type AppServerClient, type LifecycleProjection,
} from "@legioncode/sdk";
import { buildLifecycleTerminalViewModel } from "../chat-interface/LifecycleTerminalViewModel.js";
import { createWorkerDrafts, useWorkerDraft, type Draft, type WorkerDrafts } from "./workerDrafts.js";
import { WORKFLOW_CADENCE } from "./workflowPresentation.js";
import { SubagentActivity } from "./SubagentActivity.js";
import { NestedReports, usePublishSubagents, useOpenWorker, type Subagent } from "./SubagentWorkspace.js";
import { WorkflowRequestsActive } from "./WorkflowRequestRow.js";
import { WorkerUpdates, SubagentReply } from "./SubagentReply.js";
import { WorkspaceActivity } from "./WorkerWorkspaceActivity.js";
import { LocalSubagentRequests } from "./LocalSubagentRequests.js";
import { CanonicalWorkflowSurface } from "./CanonicalWorkflowSurface.js";

type Client = Pick<AppServerClient, "steerTurn" | "interruptLocalTurn" | "readLocalSubagentGraph" | "readLocalSubagentRequests" | "replayLocalSubagentLifecycleEvents" | "readLocalWorkerReplies">;
type GraphParams = Parameters<Client["readLocalSubagentGraph"]>[0];
type RequestPage = Extract<Awaited<ReturnType<Client["readLocalSubagentRequests"]>>, { status: "available" }>;
type Graph = Awaited<ReturnType<Client["readLocalSubagentGraph"]>>;
export type Member = Extract<Graph, { status: "available" }>["children"][number];
type Scope = Omit<GraphParams, "after" | "limit" | "validator" | "includeRequests">;
type TranscriptDrain = { current: Promise<void> | null };

function directoryId(scope: Scope, worker: string) {
  return JSON.stringify([scope.turnId, scope.runAttemptId, worker]);
}

function groupAssignments(children: readonly Member[]) {
  const groups = new Map<string, Member[]>();
  for (const child of children) {
    const id = child.worker?.id ?? child.delegationId;
    const group = groups.get(id) ?? [];
    group.push(child);
    groups.set(id, group);
  }
  return [...groups].map(([id, group]) => {
    group.sort((a, b) => (a.worker?.generation ?? 0) - (b.worker?.generation ?? 0));
    const startedAt = group[0]?.startedAt;
    return { id, member: group.pop()!, previous: group, start: startedAt ? Date.parse(startedAt) : Infinity };
  }).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

function assignmentActivity(assignments: readonly Member[], messages: Props["messages"], attempt: string) {
  const activity: NonNullable<Subagent["report"]["activity"]>[number][] = [];
  for (const task of assignments) {
    if (task.startedAt) {
      activity.push({ kind: (task.worker?.generation ?? 1) > 1 ? "followup" : "started", at: task.startedAt });
    }
    for (const receipt of messages ?? []) {
      if (!receipt.target && receipt.attempt === attempt && receipt.worker === task.worker?.id && receipt.turn === task.scope.turnId)
        activity.push({ kind: "message", at: receipt.at, count: receipt.count });
    }
    const kind = task.executionEvidence;
    if (task.settledAt && (kind === "completed" || kind === "failed" || kind === "interrupted")) {
      activity.push({ kind, at: task.settledAt });
    }
  }
  return activity;
}

const button = "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-zinc-400 hover:bg-white/5 hover:text-zinc-100 disabled:opacity-50";

type Props = {
  client: Client;
  scope: Scope;
  parentEnded: boolean;
  showActivity?: boolean;
  messages?: LifecycleProjection["localAgentMessages"];
  actions?: LifecycleProjection["localWorkerActions"];
  renderApproval?: (context: {
    scope: Scope;
    projection: LifecycleProjection;
    refresh: () => void;
    stop: () => Promise<void>;
  }) => ReactNode;
};

export function LocalSubagentInspector({ client, scope, messages, actions, parentEnded, showActivity, renderApproval }: Props) {
  const { workspaceId, threadId, runId, turnId, runAttemptId } = scope;
  const stable = useMemo(() => ({ workspaceId, threadId, runId, turnId, runAttemptId }),
    [workspaceId, threadId, runId, turnId, runAttemptId]);
  const [owner] = useState(createLocalSubagentGraphReadOwner);
  const transcriptDrain = useRef<Promise<void> | null>(null);
  return <GraphPage key={JSON.stringify(stable)} client={client} scope={stable}
    owner={owner} showActivity={showActivity} messages={messages} actions={actions} parentEnded={parentEnded} transcriptDrain={transcriptDrain} renderApproval={renderApproval} />;
}

function GraphPage({ client, scope, messages, actions, parentEnded, owner, transcriptDrain, showActivity = true, renderApproval }: Props & {
  owner: ReturnType<typeof createLocalSubagentGraphReadOwner>;
  transcriptDrain: TranscriptDrain;
}) {
  const [page, setPage] = useState<Exclude<Graph, { status: "unchanged" }> | null>(null);
  const [requests, setRequests] = useState<RequestPage | null>(null);
  const [loading, setLoading] = useState(true);
  const openWorker = useOpenWorker();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [drafts] = useState(createWorkerDrafts);
  const message = useCallback(async (child: Member, draft: Draft) => {
    const { turnId, threadId, workspaceId, runAttemptId } = child.scope;
    if (drafts.get(turnId) !== draft || draft.pending || !draft.text.trim()) return;
    drafts.set(turnId, { ...draft, pending: true });
    const finish = (next: Draft) => {
      const current = drafts.get(turnId);
      if (current?.id !== draft.id) return;
      // Replay can confirm delivery before the transport finishes. Release
      // the composer without downgrading that confirmation on a late error.
      if (current.state === "applied" || (current.state === "accepted" && next.state !== "applied")) {
        drafts.set(turnId, { ...current, pending: false });
      } else {
        drafts.set(turnId, next);
      }
    };
    try {
      const receipt = await client.steerTurn(SteerTurnCommandSchema.parse({
        operation: "turn.steer", clientInputId: draft.id, threadId, workspaceId,
        expectedTurnId: turnId, expectedRunAttemptId: runAttemptId,
        content: { text: draft.text, images: [] },
      }));
      if ((receipt.status !== "accepted" && receipt.status !== "applied") ||
          (receipt.status === "accepted" && receipt.clientInputId !== draft.id) ||
          receipt.targetTurnId !== turnId || receipt.targetRunAttemptId !== runAttemptId) {
        throw new Error("Delivery unconfirmed");
      }
      finish({ id: draft.id, text: "", state: receipt.status });
    } catch {
      finish({ ...draft, state: "error" });
    } finally {
      following.current?.refresh();
    }
  }, [client, drafts]);
  const [stopErrors, setStopErrors] = useState<ReadonlySet<string>>(new Set());
  const following = useRef<ReturnType<typeof followLocalSubagentGraph> | null>(null);
  const [laterPage, setLaterPage] = useState(false);
  useLayoutEffect(() => {
    const continuation = followLocalSubagentGraph({
      client, scope, owner,
      visible: () => document.visibilityState !== "hidden",
      includeRequests: () => true,
      publish(graph, pending, busy) {
        setPage(graph);
        setRequests(pending);
        setLoading(busy);
      },
    });
    following.current = continuation;
    const visibilityChanged = () => continuation.visibilityChanged();
    document.addEventListener("visibilitychange", visibilityChanged);
    continuation.refresh();
    return () => {
      continuation.close();
      following.current = null;
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [client, scope, owner]);

  useLayoutEffect(() => {
    if (page?.status !== "unavailable") return;
    const reconnect = () => {
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      setLaterPage(false);
      void following.current?.graph(null);
    };
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
    };
  }, [page?.status]);

  // A verified terminal page can arrive before the next graph refresh.
  // Keep its outcome by turn, never by the worker reused for a follow-up.
  const [settled, setSettled] = useState(new Map<string, Pick<NonNullable<LifecycleProjection["terminal"]>, "state" | "occurredAt">>());
  const settle = useCallback((turn: string, terminal: Pick<NonNullable<LifecycleProjection["terminal"]>, "state" | "occurredAt">) => {
    const { state, occurredAt } = terminal;
    setSettled(last => last.has(turn) ? last : new Map(last).set(turn, { state, occurredAt }));
    following.current?.refresh();
  }, []);

  const stopPending = useRef(new Set<string>());
  const stop = useCallback(async (member: Member) => {
    const target = member.scope;
    const controller = following.current;
    if (!controller || stopping.has(target.turnId) || stopPending.current.has(target.turnId)) return;
    stopPending.current.add(target.turnId);
    setStopErrors(last => { const next = new Set(last); next.delete(target.turnId); return next; });
    setStopping((prior) => new Set(prior).add(target.turnId));
    try {
      const receipt = await client.interruptLocalTurn({ ...target, reason: "Stopped from parent conversation." });
      const terminal = receipt.terminalEvent;
      if (receipt.runId !== target.runId ||
        (receipt.status === "settled" ? !terminal : !receipt.accepted || receipt.status !== "interrupt_requested") ||
        (terminal && (terminal.threadId !== target.threadId || terminal.turnId !== target.turnId ||
          terminal.runAttemptId !== target.runAttemptId))) throw new Error("Unconfirmed subagent stop");
      if (terminal) {
        if (terminal.type !== "turn.completed" && terminal.type !== "turn.interrupted" && terminal.type !== "turn.failed")
          throw new Error("Invalid terminal event");
        if (following.current === controller) settle(target.turnId, {
          state: terminal.type === "turn.completed" ? "completed" : terminal.type === "turn.failed" ? "failed" : "interrupted",
          occurredAt: terminal.createdAt,
        });
      }
    } catch {
      if (following.current !== controller) return;
      setStopErrors(last => new Set(last).add(target.turnId));
      setStopping((prior) => { const next = new Set(prior); next.delete(target.turnId); return next; });
    } finally {
      stopPending.current.delete(target.turnId);
      controller.refresh();
    }
  }, [client, settle, stopping]);

  const graph = page?.status === "available" ? page : null;
  const live = !parentEnded && !!graph && (graph.root.executionEvidence === "started" || graph.root.executionEvidence === "bound") &&
    graph.root.seal !== "stopped";
  const members = useMemo(() => graph?.children.map((member): Member => {
    const terminal = settled.get(member.scope.turnId);
    if (!terminal || member.settledAt) return member;
    return { ...member, executionEvidence: terminal.state, settledAt: terminal.occurredAt };
  }) ?? [], [graph, settled]);
  const [nested, setNested] = useState(new Map<string, readonly Subagent[]>());
  const capture = useCallback((turn: string, agents: readonly Subagent[]) => {
    setNested(last => {
      const next = new Map(last);
      next.delete(turn);
      next.set(turn, agents);
      // A graph page contains at most 24 assignments.
      if (next.size > 24) next.delete(next.keys().next().value!);
      return next;
    });
  }, []);
  const descendants = useMemo(() => members.flatMap(member => {
    const reports = nested.get(member.scope.turnId) ?? [];
    if (live && !member.settledAt &&
        (member.executionEvidence === "started" || member.executionEvidence === "bound")) return reports;
    // The graph can settle while the transcript is closed. Keep the worker
    // selectable for replay without attributing the owner's outcome to it.
    return reports.map((agent): Subagent => {
      const { report } = agent;
      if (report.status !== "working") return member.settledAt || member.executionEvidence === "evicted"
        ? { ...agent, report: { ...report, attemptEnded: true } } : agent;
      return { ...agent, report: {
        ...report, status: "unknown", parentEnded: true, cloudPreview: undefined,
        inspections: report.inspections?.filter(item => item.state !== "running"),
      } };
    });
  }), [members, nested, live]);
  usePublishSubagents(descendants);
  const agents = useMemo(() => groupAssignments(members).map(({ id, member, previous }): Subagent => {
    const active = member.executionEvidence === "started" || member.executionEvidence === "bound";
    const status = active && live ? "working" : member.executionEvidence === "evicted" ? "interrupted" :
      member.executionEvidence === "completed" || member.executionEvidence === "failed" || member.executionEvidence === "interrupted"
        ? member.executionEvidence : "unknown";
    const reportUnconfirmed = status === "completed" && member.resultState === "cancelled";
    const updates = (task: Member) => messages?.flatMap(receipt =>
      receipt.target && receipt.attempt === scope.runAttemptId && receipt.worker === id && receipt.turn === task.scope.turnId
        ? [{ id: String(receipt.sequence), createdAt: receipt.at, childTurnId: receipt.turn, target: receipt.target,
            name: receipt.target === "parent" ? "parent" : members.find(peer => peer.worker?.id === receipt.target)?.name ?? "another worker" }]
        : []);
    const history = (task: Member) => actions?.filter(receipt =>
      receipt.attempt === scope.runAttemptId && receipt.worker === id && receipt.turn === task.scope.turnId
    ).map(({ action }) => action.state === "running" && (task.settledAt || task.executionEvidence === "evicted" || parentEnded)
      ? { ...action, state: "interrupted" as const } : action);
    const inspections = history(member);
    const isStopping = live && active && stopping.has(member.scope.turnId);
    const interactive = live && member.executionEvidence === "started" && !stopping.has(member.scope.turnId);
    return {
      id: directoryId(scope, id), workerId: id, turnId: scope.turnId, name: member.name, attemptId: scope.runAttemptId,
      replyPreview: member.replyPreview,
      reportUnconfirmed,
      localTurns: [...previous, member].map(task => task.scope.turnId),
      activeRequest: interactive && requests?.revision === graph?.revision
        ? requests?.requests.find(request => request.turnId === member.scope.turnId)?.kind : undefined,
      report: {
        title: member.name, provider: "native", status, replies: [],
        inspections,
        activity: assignmentActivity([...previous, member], messages, scope.runAttemptId),
        reportedAgentRole: member.worker ? LOCAL_SUBAGENT_ROLES[member.worker.role].name : undefined,
        firstObservedAt: member.startedAt, lastObservedAt: member.settledAt ?? member.startedAt,
        reportedModel: member.modelId, reportedReasoningEffort: member.reasoningEffort,
      },
      stop: live && active ? () => void stop(member) : undefined,
      stopping: isStopping,
      detail: <>
        {previous.map(prior => (
          <div key={prior.delegationId}>
            <EarlierTranscript capture={capture} drafts={drafts} updates={updates(prior)} inspections={history(prior)} sequenceHint={prior.sequence} client={client} root={scope} child={prior} drain={transcriptDrain} />
            <EarlierDraft drafts={drafts} turn={prior.scope.turnId} />
          </div>
        ))}
        <ChildTranscript capture={capture} drafts={drafts} updates={updates(member)} inspections={inspections} key={member.delegationId} client={client} root={scope} child={member}
          drain={transcriptDrain} sequenceHint={member.sequence} onSettled={active || member.executionEvidence === "attempt_terminal" ? settle : undefined}
          interactive={interactive} renderApproval={interactive ? (projection) => renderApproval?.({
            scope: member.scope, projection, stop: () => stop(member), refresh: () => following.current?.refresh(),
          }) : undefined} />
        {live && active && stopErrors.has(member.scope.turnId) &&
          <p role="alert" className="py-1 text-xs text-amber-200">Couldn’t confirm that {member.name} stopped. Check its status and try again.</p>}
        <ChildComposer key={member.scope.turnId} name={member.name} active={interactive} stopping={isStopping}
          drafts={drafts} turn={member.scope.turnId}
          send={draft => void message(member, draft)} />
      </>,
    };
  }), [capture, members, requests, graph?.revision, settle, drafts, messages, actions, parentEnded, message, live, client, scope, renderApproval, stop, stopping, stopErrors, transcriptDrain]);
  usePublishSubagents(agents);

  return (
    <div className="min-w-0">
      {live && requests?.revision === graph?.revision ? (
        <LocalSubagentRequests page={requests} members={members} rootTurnId={scope.turnId}
          loading={loading} open={(member) => openWorker?.(directoryId(scope, member.worker?.id ?? member.delegationId))}
          load={(after) => { void following.current?.requests(after); }} />
      ) : null}
      {agents.length ? showActivity && <SubagentActivity agents={agents} /> : (
        <p role="status" className={WORKFLOW_CADENCE + " text-zinc-400"}>
          {loading ? "Loading subagent activity…" : live ? "Starting subagents…" : page?.status === "stale" ? "Assignments changed." :
            graph ? "No subagents started." : "Couldn’t load subagents."}
          {!loading && !live ? <button className={button} type="button" onClick={() => {
            setLaterPage(false); void following.current?.graph(null);
          }}>Retry</button> : null}
        </p>
      )}
      {laterPage ? <button type="button" className={button} disabled={loading}
        onClick={() => { setLaterPage(false); void following.current?.graph(null); }}>First assignments</button> : null}
      {graph?.next ? <button type="button" className={button} disabled={loading}
        onClick={() => { setLaterPage(true); void following.current?.graph(graph.next); }}>More assignments</button> : null}
    </div>
  );
}

function EarlierDraft({ drafts, turn }: { drafts: WorkerDrafts; turn: string }) {
  const draft = useWorkerDraft(drafts, turn);
  return draft?.text ? <details className="my-2 text-sm text-zinc-400">
    <summary>Earlier draft · delivery unconfirmed</summary>
    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{draft.text}</p>
  </details> : null;
}

function ChildComposer({ name, active, stopping, drafts, turn, send }: {
  stopping: boolean;
  name: string;
  active: boolean;
  drafts: WorkerDrafts;
  turn: string;
  send: (draft: Draft) => void;
}) {
  const draft = useWorkerDraft(drafts, turn);
  if (!active && !draft?.text) return null;
  const busy = draft?.pending;
  return (
    <form className="sticky bottom-0 mt-4 rounded-xl border border-[var(--lc-color-border)] bg-zinc-900 p-2"
      onSubmit={event => {
        event.preventDefault();
        if (active && !busy && draft?.text.trim()) send(draft);
      }}>
      <textarea aria-label={"Message " + name} placeholder={"Message " + name} maxLength={2048}
        className="block w-full resize-none bg-transparent p-1 text-sm outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
        rows={2} value={draft?.text ?? ""} readOnly={!active || busy}
        onChange={event => drafts.set(turn, { id: crypto.randomUUID(), text: event.currentTarget.value, state: "editing" })}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="flex items-center justify-between gap-2">
        <span role="status" className="text-xs text-zinc-400">
          {stopping ? "Stopping…" : !active ? "Messaging unavailable. Draft retained." : busy ? "Sending…" : draft?.state === "error" ? "Delivery unconfirmed."
            : draft?.state === "accepted" ? "Queued for the next step" : draft?.state === "applied" ? "Applied" : ""}
        </span>
        <button type="submit" className={button} disabled={!active || busy || !draft?.text.trim()}>
          {busy ? "Sending…" : draft?.state === "error" ? "Retry" : "Send"}
        </button>
      </div>
    </form>
  );
}

function EarlierTranscript(props: Parameters<typeof ChildTranscript>[0]) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="mb-2" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm text-zinc-400">
        Earlier assignment {props.child.worker?.generation}
        {props.child.startedAt && " · " + new Date(props.child.startedAt).toLocaleString()}
      </summary>
      {expanded && <ChildTranscript {...props} />}
    </details>
  );
}

function ChildTranscript({ capture, drafts, client, root, child, updates, inspections, drain, sequenceHint, renderApproval, interactive = false, onSettled }: {
  capture: (turn: string, agents: readonly Subagent[]) => void;
  drafts: WorkerDrafts;
  interactive?: boolean;
  onSettled?: (turn: string, terminal: NonNullable<LifecycleProjection["terminal"]>) => void;
  client: Client;
  root: Scope;
  child: Member;
  updates?: Subagent["report"]["sentMessages"];
  inspections?: Subagent["report"]["inspections"];
  drain: TranscriptDrain;
  sequenceHint: number | undefined;
  renderApproval?: (projection: LifecycleProjection) => ReactNode;
}) {
  const { threadId, turnId, runId, runAttemptId } = child.scope;
  const delegationId = child.delegationId;
  const transcript = useMemo(() => ({ ...root, child: { threadId, turnId, runId, runAttemptId, delegationId } }),
    [root, threadId, turnId, runId, runAttemptId, delegationId]);
  const publishNested = useMemo(() => {
    const localReplyReader: NonNullable<Subagent["localReplyReader"]> = {
      readWorkerReplies: (params, signal) => client.readLocalWorkerReplies({ ...params, transcript }, signal),
    };
    return (turn: string, agents: readonly Subagent[]) => {
      if (turn === turnId) capture(turn, agents.map(agent => ({ ...agent, localReplyReader })));
    };
  }, [capture, client, transcript, turnId]);
  const [projection, setProjection] = useState(() => createLifecycleProjection(child.scope.turnId));
  const accepted = useRef(projection);
  const attempted = useRef({ hint: 0, afterSequence: 0 });

  const [state, setState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const active = useRef<AbortController | null>(null);

  const load = useCallback((hint: number | undefined) => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    if (hint !== undefined && hint >= attempted.current.hint) {
      attempted.current = { hint, afterSequence: accepted.current.lastSequence };
    }
    setState("loading");
    // The SDK fences replay and chunk consumption, while the shared slot also
    // waits for a previously selected child's outstanding transport to drain.
    const operation = Promise.resolve(drain.current).then(async () => {
      if (request.signal.aborted) return;
      const { threadId, turnId, runAttemptId } = transcript.child;
      let outcome: "ready" | "unavailable" = "unavailable";
      try {
        // A verified page can contain fewer events than the requested limit.
        const maxPages = hint === undefined ? 1 : 3;
        for (let index = 0; index < maxPages; index += 1) {
          if (request.signal.aborted) return;
          const afterSequence = accepted.current.lastSequence;
          const page = await client.replayLocalSubagentLifecycleEvents({
            ...transcript,
            afterSequence: afterSequence || null, limit: 40,
          }, { signal: request.signal });
          if (request.signal.aborted) return;
          if (page.events.some((event, index) => event.turnId !== turnId || event.threadId !== threadId ||
              event.runAttemptId !== runAttemptId || event.sequence !== afterSequence + index + 1) ||
              page.nextSequence !== (page.events.at(-1)?.sequence ?? null) ||
              (page.recovery && (page.recovery.turnId !== turnId || page.recovery.threadId !== threadId ||
                page.recovery.runAttemptId !== runAttemptId))) {
            throw new Error("Child transcript page does not match its scope");
          }
          if (page.events.length === 0 && (hint ?? 0) > afterSequence)
            throw new Error("Child transcript is behind the confirmed graph");
          const next = applyConversationLifecycleRecovery(
            page.events.reduce(applyConversationLifecycleEvent, accepted.current), page.recovery,
          );
          if (next.lastSequence !== (page.nextSequence ?? afterSequence))
            throw new Error("Child transcript projection did not accept the page");
          drafts.reconcile(turnId, page.events);
          accepted.current = next;
          setProjection(next);
          if (page.nextSequence === null || hint === undefined || next.lastSequence >= hint) break;
        }
        outcome = "ready";
      } catch {
        // Keep the verified prefix read-only. Retry from its last accepted
        // sequence without replaying or duplicating earlier replies.
        outcome = "unavailable";
      } finally {
        if (active.current === request) active.current = null;
        if (!request.signal.aborted) setState(outcome);
      }
    }).finally(() => {
      if (active.current === request) active.current = null;
      if (drain.current === operation) drain.current = null;
    });
    drain.current = operation;
  }, [client, transcript, drain, drafts]);

  useLayoutEffect(() => {
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (state !== "unavailable") return;
    const retry = () => load(sequenceHint);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state, load, sequenceHint]);

  useLayoutEffect(() => {
    if (state === "idle" || (state === "unavailable" && sequenceHint !== undefined && sequenceHint > attempted.current.hint)) {
      load(sequenceHint);
      return;
    }
    if (state !== "ready" || sequenceHint === undefined || sequenceHint <= projection.lastSequence) return;

    const { hint, afterSequence } = attempted.current;
    const advancedOnSameHint = sequenceHint === hint && projection.lastSequence > afterSequence;
    if (sequenceHint <= hint && !advancedOnSameHint) return;

    // Yield between bounded batches and cancel when the confirmed view changes.
    const tick = setTimeout(() => load(sequenceHint), 0);
    return () => clearTimeout(tick);
  }, [load, projection.lastSequence, sequenceHint, state]);

  useLayoutEffect(() => {
    if (projection.terminal) onSettled?.(child.scope.turnId, projection.terminal);
  }, [child.scope.turnId, projection.terminal, onSettled]);

  const current = interactive && !projection.recovery && state === "ready" && projection.lastSequence === sequenceHint && !projection.terminal;
  const terminal = buildLifecycleTerminalViewModel(projection);
  const assistantText = projection.assistantText || (terminal?.state === "completed" ? terminal.content : "");
  const loading = state === "idle" || state === "loading";

  return (
    <section aria-label={child.name + " transcript"} className="mb-3 min-w-0 space-y-2 text-zinc-200">
      {state === "unavailable" ? (
        <p role="status" className="text-sm text-zinc-400">
          Couldn’t load this conversation. <button type="button" className={button} onClick={() => load(sequenceHint)}>Retry</button>
        </p>
      ) : !projection.lastSequence ? (
        <p role="status" className="text-sm text-zinc-400">{loading ? "Opening conversation…" : "Waiting for the first update…"}</p>
      ) : null}
      {projection.recovery && !projection.terminal && <p role="status">Worker recovery pending</p>}
      {current && projection.pendingApproval ? renderApproval?.(projection) : null}
      {projection.lastSequence > 0 ? (
        <NestedReports.Provider value={publishNested}>
          <WorkflowRequestsActive.Provider value={current}>
            <CanonicalWorkflowSurface projection={projection} live={current}
              workerActivity={inspections?.length || updates?.length ? <>
                <WorkspaceActivity inspections={inspections} />
                <WorkerUpdates reports={updates} />
              </> : undefined} />
          </WorkflowRequestsActive.Provider>
        </NestedReports.Provider>
      ) : null}
      {assistantText ? (
        <SubagentReply text={assistantText} />
      ) : null}
      {terminal && terminal.state !== "completed" ? (
        <p role="status">{terminal.content || (terminal.state === "failed_runtime" ? "This subagent failed." : "This subagent was stopped.")}</p>
      ) : null}
    </section>
  );
}
