import { useCallback, useLayoutEffect, useMemo, type ReactNode, useRef, useState } from "react";
import {
  applyConversationLifecycleEvent, applyConversationLifecycleRecovery, createLifecycleProjection,
  createLocalSubagentGraphReadOwner, followLocalSubagentGraph, type AppServerClient, type LifecycleProjection,
} from "@legioncode/sdk";
import { buildLifecycleTerminalViewModel } from "../chat-interface/LifecycleTerminalViewModel.js";
import { SubagentActivity } from "./SubagentActivity.js";
import { usePublishSubagents, useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";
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
  const workspace = useSubagentWorkspace();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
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

  const stop = useCallback(async (member: Member) => {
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
  }, [client, stopping]);

  const graph = page?.status === "available" ? page : null;
  const live = !!graph && (graph.root.executionEvidence === "started" || graph.root.executionEvidence === "bound") &&
    graph.root.seal !== "stopped";
  const agents = useMemo(() => (graph?.children ?? []).map((member): Subagent => {
    const active = member.executionEvidence === "started" || member.executionEvidence === "bound";
    const status = member.executionEvidence === "started" || member.executionEvidence === "bound" || member.executionEvidence === "attempt_terminal"
      ? live ? "working" : "unknown"
      : member.executionEvidence;
    return {
      id: member.delegationId, name: member.name, attemptId: scope.runAttemptId,
      report: {
        title: member.name, provider: "native", status, replies: [],
        firstObservedAt: member.startedAt, lastObservedAt: member.settledAt ?? member.startedAt,
        reportedModel: member.modelId, reportedReasoningEffort: member.reasoningEffort,
      },
      stop: live && active ? () => void stop(member) : undefined,
      stopping: stopping.has(member.scope.turnId),
      detail: <ChildTranscript key={member.delegationId} client={client} root={scope} child={member}
        drain={transcriptDrain} sequenceHint={member.sequence}
        renderApproval={live ? (projection) => renderApproval?.({
          scope: member.scope, projection, stop: () => stop(member), refresh: () => following.current?.refresh(),
        }) : undefined} />,
    };
  }), [graph, live, client, scope, renderApproval, stop, stopping, transcriptDrain]);
  usePublishSubagents(agents);

  return (
    <div className="min-w-0">
      {live && requests?.revision === graph?.revision ? (
        <LocalSubagentRequests page={requests} members={graph?.children ?? []} rootTurnId={scope.turnId}
          loading={loading} open={(member) => workspace?.open(member.delegationId)}
          load={(after) => { void following.current?.requests(after); }} />
      ) : null}
      {error ? <p role="alert" className="py-1 text-xs text-amber-200">{error}</p> : null}
      {agents.length ? <SubagentActivity agents={agents} /> : (
        <p role="status" className="text-sm text-zinc-400">
          {loading || live ? "Starting subagents…" : page?.status === "stale" ? "Assignments changed." :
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

function ChildTranscript({ client, root, child, drain, sequenceHint, renderApproval }: {
  client: Client;
  root: Scope;
  child: Member;
  drain: TranscriptDrain;
  sequenceHint: number | undefined;
  renderApproval?: (projection: LifecycleProjection) => ReactNode;
}) {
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
    <section aria-label={child.name + " transcript"} className="min-w-0 space-y-4 text-zinc-200">
      {state === "unavailable" ? (
        <p role="status" className="text-sm text-zinc-400">
          Couldn’t load this conversation. <button type="button" className={button} onClick={() => load(sequenceHint)}>Retry</button>
        </p>
      ) : !projection.lastSequence ? (
        <p role="status" className="text-sm text-zinc-400">{loading ? "Opening conversation…" : "Waiting for the first update…"}</p>
      ) : null}
      {projection.pendingApproval && !projection.terminal ? renderApproval?.(projection) : null}
      {projection.lastSequence > 0 ? <CanonicalWorkflowSurface projection={projection} live={!projection.terminal} /> : null}
      {assistantText ? (
        <ChatMessage message={{ id: child.scope.turnId, role: "assistant", content: assistantText }} />
      ) : null}
      {terminal && terminal.state !== "completed" ? (
        <p role="status">{terminal.content || (terminal.state === "failed_runtime" ? "This subagent failed." : "This subagent was stopped.")}</p>
      ) : null}
    </section>
  );
}
