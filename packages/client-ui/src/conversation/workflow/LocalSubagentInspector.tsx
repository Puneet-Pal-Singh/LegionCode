import { useCallback, useLayoutEffect, useId, useMemo, type ReactNode, useRef, useState } from "react";
import {
  applyConversationLifecycleEvent, applyConversationLifecycleRecovery, createLifecycleProjection,
  createLocalSubagentGraphReadOwner, followLocalSubagentGraph, type AppServerClient, type LifecycleProjection,
} from "@legioncode/sdk";
import { buildLifecycleTerminalViewModel } from "../chat-interface/LifecycleTerminalViewModel.js";
import { ArrowLeft, ChevronDown, ChevronRight, GitFork } from "lucide-react";
import { SubagentMark } from "../SubagentPicker.js";
import { SubagentRow, isActive } from "./SubagentRow.js";
import { ChatMessage } from "../ChatMessage.js";
import { LocalSubagentRequests } from "./LocalSubagentRequests.js";
import { CanonicalWorkflowSurface } from "./CanonicalWorkflowSurface.js";

type Client = Pick<AppServerClient, "interruptLocalTurn" | "readLocalSubagentGraph" | "readLocalSubagentRequests" | "replayLocalSubagentLifecycleEvents">;
type GraphParams = Parameters<Client["readLocalSubagentGraph"]>[0];
type RequestPage = Extract<Awaited<ReturnType<Client["readLocalSubagentRequests"]>>, { status: "available" }>;
type Graph = Awaited<ReturnType<Client["readLocalSubagentGraph"]>>;
export type Member = Extract<Graph, { status: "available" }>["children"][number];
type Scope = Omit<GraphParams, "after" | "limit" | "validator" | "includeRequests">;
type TranscriptDrain = { current: Promise<void> | null };

const button = "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-zinc-400 hover:bg-white/5 hover:text-zinc-100 disabled:opacity-50";

type Props = {
  client: Client;
  scope: Scope;
  renderApproval?: (context: {
    scope: Scope;
    projection: LifecycleProjection;
    refresh: () => void;
    stop: () => Promise<void>;
  }) => ReactNode;
};

export function LocalSubagentInspector({ client, scope, renderApproval }: Props) {
  const { workspaceId, threadId, runId, turnId, runAttemptId } = scope;
  const stable = useMemo(() => ({ workspaceId, threadId, runId, turnId, runAttemptId }),
    [workspaceId, threadId, runId, turnId, runAttemptId]);
  const [owner] = useState(createLocalSubagentGraphReadOwner);
  const transcriptDrain = useRef<Promise<void> | null>(null);
  return <GraphPage key={JSON.stringify(stable)} client={client} scope={stable}
    owner={owner} transcriptDrain={transcriptDrain} renderApproval={renderApproval} />;
}

function GraphPage({ client, scope, owner, transcriptDrain, renderApproval }: Props & {
  owner: ReturnType<typeof createLocalSubagentGraphReadOwner>;
  transcriptDrain: TranscriptDrain;
}) {
  const [page, setPage] = useState<Exclude<Graph, { status: "unchanged" }> | null>(null);
  const [requests, setRequests] = useState<RequestPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<{ member: Member; row: HTMLButtonElement } | null>(null);
  const [expanded, setExpanded] = useState<boolean>();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const following = useRef<ReturnType<typeof followLocalSubagentGraph> | null>(null);
  const selection = useRef<typeof selected>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [laterPage, setLaterPage] = useState(false);
  useLayoutEffect(() => {
    const continuation = followLocalSubagentGraph({
      client, scope, owner,
      visible: () => document.visibilityState !== "hidden",
      includeRequests: () => true,
      publish(graph, pending, busy, completeFirstPage) {
        setPage(graph);
        setRequests(pending);
        setLoading(busy);
        const member = selection.current?.member;
        if (member && (graph?.status !== "available" ||
            (completeFirstPage && graph.status === "available" && !graph.children.some((child) =>
              child.delegationId === member.delegationId && sameScope(child.scope, member.scope))))) {
          selection.current = null;
          setSelected(null);
        }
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


  function closeChild() {
    if (!selected) return;
    selection.current = null;
    setSelected(null);
    if (selected.row.isConnected) selected.row.focus();
    else heading.current?.focus();
  }

  function openChild(member: Member, row: HTMLButtonElement) {
    setExpanded(true);
    selection.current = { member, row };
    setSelected(selection.current);
  }

  async function stop(member: Member) {
    const target = member.scope;
    const controller = following.current;
    if (!controller || stopping.has(target.turnId)) return;
    setError(undefined);
    setStopping((prior) => new Set(prior).add(target.turnId));
    try {
      const receipt = await client.interruptLocalTurn({ ...target, reason: "Stopped from parent conversation." });
      const terminal = receipt.terminalEvent;
      if (receipt.runId !== target.runId || (!receipt.accepted && receipt.status !== "settled") ||
        (terminal && (terminal.threadId !== target.threadId || terminal.turnId !== target.turnId ||
          terminal.runAttemptId !== target.runAttemptId))) throw new Error("Unconfirmed subagent stop");
    } catch {
      if (following.current !== controller) return;
      setError("Couldn’t confirm that " + member.name + " stopped. Check its status and try again.");
      setStopping((prior) => { const next = new Set(prior); next.delete(target.turnId); return next; });
    } finally {
      controller.refresh();
    }
  }

  const graph = page?.status === "available" ? page : null;
  const members = graph?.children ?? [];
  const active = members.filter(isActive).length;
  const completed = members.filter((item) => item.executionEvidence === "completed").length;
  const live = !!graph && isActive(graph.root) && graph.root.seal !== "stopped";
  const show = expanded ?? (live || active > 0 || !members.length);
  const current = selected && members.find((item) => item.delegationId === selected.member.delegationId &&
    sameScope(item.scope, selected.member.scope));
  const label = members.length ? members.length + (members.length === 1 ? " subagent" : " subagents") : "Subagents";
  const summary = active ? active + " running" : !members.length ? "" :
    completed === members.length ? (live ? "Combining findings" : "Completed") :
    completed + " of " + members.length + " completed";
  return (
    <section aria-label="Subagents" className="min-w-0" onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !show) return;
      event.preventDefault();
      event.stopPropagation();
      if (selected) closeChild();
      else { setExpanded(false); heading.current?.focus(); }
    }}>
      <button ref={heading} type="button" className="flex w-full items-center gap-2 rounded-lg py-1.5 text-sm text-zinc-300 hover:text-white"
        aria-controls={id} aria-expanded={show} onClick={() => { if (show) closeChild(); setExpanded(!show); }}>
        <GitFork size={16} className="rotate-180 text-zinc-400" />
        <span className="font-medium">{label}</span>
        <span role="status" className="text-xs text-zinc-400">{summary}</span>
        {show ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {live && requests?.revision === graph?.revision ? (
        <LocalSubagentRequests page={requests} members={members} rootTurnId={scope.turnId}
          loading={loading} open={openChild} load={(after) => { void following.current?.requests(after); }} />
      ) : null}
      {error ? <p role="alert" className="py-1 text-xs text-amber-200">{error}</p> : null}
      <div id={id} hidden={!show}>
        {!graph || !members.length ? (
          <p role="status" className="ml-6 text-xs text-zinc-400">
            {loading || live ? "Starting subagents…" : page?.status === "stale" ? "Assignments changed." :
              graph ? "No subagents started." : "Couldn’t load subagents."}
            {!loading && !live ? <button className={button} type="button" onClick={() => {
              setLaterPage(false); void following.current?.graph(null);
            }}>Retry</button> : null}
          </p>
        ) : (
          <ul aria-label="Assignments" className="ml-[7px]">
            {members.map((member) => (
              <SubagentRow member={member} key={member.delegationId} selected={current === member}
                stopping={stopping.has(member.scope.turnId) || graph.root.seal === "stopped"}
                canStop={live} onStop={() => { void stop(member); }}
                onSelect={(row) => current === member ? closeChild() : openChild(member, row)} />
            ))}
          </ul>
        )}
        {laterPage ? <button type="button" className={button} disabled={loading}
          onClick={() => { closeChild(); setLaterPage(false); void following.current?.graph(null); }}>First assignments</button> : null}
        {graph?.next ? <button type="button" className={button} disabled={loading}
          onClick={() => { closeChild(); setLaterPage(true); void following.current?.graph(graph.next); }}>More assignments</button> : null}
        {current && selected ? (
          <ChildTranscript key={current.delegationId} client={client} root={scope} child={selected.member}
            drain={transcriptDrain} sequenceHint={current.sequence} onClose={closeChild}
            renderApproval={live ? (projection) => renderApproval?.({
              scope: current.scope, projection, stop: () => stop(current), refresh: () => following.current?.refresh(),
            }) : undefined} />
        ) : null}
      </div>
    </section>
  );
}

function ChildTranscript({ client, root, child, drain, sequenceHint, onClose, renderApproval }: {
  client: Client;
  root: Scope;
  child: Member;
  drain: TranscriptDrain;
  sequenceHint: number | undefined;
  onClose: () => void;
  renderApproval?: (projection: LifecycleProjection) => ReactNode;
}) {
  const [projection, setProjection] = useState(() => createLifecycleProjection(child.scope.turnId));
  const accepted = useRef(projection);
  const attempted = useRef({ hint: 0, afterSequence: 0 });

  const [state, setState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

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
      const { threadId, turnId, runId, runAttemptId } = child.scope;
      let outcome: "ready" | "unavailable" = "unavailable";
      try {
        // A verified page can contain fewer events than the requested limit.
        const maxPages = hint === undefined ? 1 : 3;
        for (let index = 0; index < maxPages; index += 1) {
          if (request.signal.aborted) return;
          const afterSequence = accepted.current.lastSequence;
          const page = await client.replayLocalSubagentLifecycleEvents({
            ...root, child: { threadId, turnId, runId, runAttemptId, delegationId: child.delegationId },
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
          if (page.events.length === 0 && (hint ?? 0) > afterSequence) return;
          const next = applyConversationLifecycleRecovery(
            page.events.reduce(applyConversationLifecycleEvent, accepted.current), page.recovery,
          );
          if (next.lastSequence !== (page.nextSequence ?? afterSequence))
            throw new Error("Child transcript projection did not accept the page");
          accepted.current = next;
          setProjection(next);
          if (page.nextSequence === null || hint === undefined || next.lastSequence >= hint) break;
        }
        outcome = "ready";
      } catch {
        if (!request.signal.aborted) {
          accepted.current = createLifecycleProjection(turnId);
          setProjection(accepted.current);
        }
      } finally {
        if (active.current === request) active.current = null;
        if (!request.signal.aborted) setState(outcome);
      }
    }).finally(() => {
      if (active.current === request) active.current = null;
      if (drain.current === operation) drain.current = null;
    });
    drain.current = operation;
  }, [client, root, child, drain]);

  useLayoutEffect(() => {
    heading.current?.focus();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (state === "idle") {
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

  const terminal = buildLifecycleTerminalViewModel(projection);
  const assistantText = projection.assistantText || (terminal?.state === "completed" ? terminal.content : "");
  const loading = state === "idle" || state === "loading";

  return (
    <section aria-label={child.name + " transcript"} className="mt-2 space-y-3 rounded-xl bg-white/[0.025] px-3 py-3 ring-1 ring-inset ring-white/[0.07]">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={onClose}><ArrowLeft size={14} /> Back to subagents</button>
        <h4 ref={heading} tabIndex={-1} className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-zinc-100 outline-none">
          <SubagentMark name={child.name} /><span className="truncate">{child.name}</span>
        </h4>
        <span className="max-w-full truncate text-xs text-zinc-400">{child.modelId} · Read only</span>
      </div>
      {state === "unavailable" ? (
        <p role="status" className="text-sm text-zinc-400">
          Couldn’t load this conversation. <button type="button" className={button} onClick={() => load(sequenceHint)}>Retry</button>
        </p>
      ) : !projection.lastSequence ? (
        <p role="status" className="text-sm text-zinc-400">{loading ? "Opening conversation…" : "Waiting for the first update…"}</p>
      ) : null}
      {projection.pendingApproval && !projection.terminal ? renderApproval?.(projection) : null}
      {projection.lastSequence > 0 ? <CanonicalWorkflowSurface projection={projection} /> : null}
      {assistantText ? (
        <ChatMessage message={{ id: child.scope.turnId, role: "assistant", content: assistantText }} />
      ) : null}
      {terminal && terminal.state !== "completed" ? (
        <p role="status">{terminal.content || (terminal.state === "failed_runtime" ? "This subagent failed." : "This subagent was stopped.")}</p>
      ) : null}
    </section>
  );
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.workspaceId === right.workspaceId && left.threadId === right.threadId &&
    left.runId === right.runId && left.turnId === right.turnId && left.runAttemptId === right.runAttemptId;
}
