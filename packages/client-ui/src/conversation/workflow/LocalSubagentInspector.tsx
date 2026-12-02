import { useCallback, useLayoutEffect, useId, useRef, useState } from "react";
import {
  applyConversationLifecycleEvent, applyConversationLifecycleRecovery, createLifecycleProjection,
  createLocalSubagentGraphReadOwner, followLocalSubagentGraph, type AppServerClient,
} from "@legioncode/sdk";
import { buildLifecycleTerminalViewModel } from "../chat-interface/LifecycleTerminalViewModel.js";
import { ChatMessage } from "../ChatMessage.js";
import { LocalSubagentRequests } from "./LocalSubagentRequests.js";
import { CanonicalWorkflowSurface } from "./CanonicalWorkflowSurface.js";

type Client = Pick<AppServerClient, "readLocalSubagentGraph" | "readLocalSubagentRequests" | "replayLocalSubagentLifecycleEvents">;
type GraphParams = Parameters<Client["readLocalSubagentGraph"]>[0];
type RequestPage = Extract<Awaited<ReturnType<Client["readLocalSubagentRequests"]>>, { status: "available" }>;
type Graph = Awaited<ReturnType<Client["readLocalSubagentGraph"]>>;
type Member = Extract<Graph, { status: "available" }>["children"][number];
type Scope = Omit<GraphParams, "after" | "limit" | "validator">;
type TranscriptDrain = { current: Promise<void> | null };

const button = "rounded border border-zinc-700 px-2 py-1 text-sm text-zinc-200 hover:border-zinc-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50";
const evidence: Record<Member["executionEvidence"], string> = {
  bound: "Attached",
  started: "Started",
  attempt_terminal: "Attempt ended",
  completed: "Completed",
  failed: "Failed",
  interrupted: "Interrupted",
};

const resultDelivery: Record<NonNullable<Member["resultState"]>, string> = {
  pending: "Result queued",
  consuming: "Result claimed",
  consumed: "Result delivered",
  cancelled: "Result delivery cancelled",
};

export function LocalSubagentInspector({ client, scope }: { client: Client; scope: Scope }) {
  const [opened, setOpened] = useState<{ client: Client; scope: Scope } | null>(null);
  const [owner] = useState(createLocalSubagentGraphReadOwner);
  const transcriptDrain = useRef<Promise<void> | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const current = opened?.client === client && sameScope(opened.scope, scope) ? opened : null;
  if (opened && !current) setOpened(null);

  function close() {
    setOpened(null);
    trigger.current?.focus();
  }

  return (
    <section aria-label="Local subagents" className="space-y-2">
      <button ref={trigger} type="button" aria-expanded={current !== null} aria-controls={id} className={button}
        onClick={() => current ? close() : setOpened({ client, scope })}>
        {current ? "Close local subagents" : "Inspect local subagents"}
      </button>
      <div id={id} hidden={!current}>
        {current ? <GraphPage client={current.client} scope={current.scope} owner={owner} transcriptDrain={transcriptDrain} onClose={close} /> : null}
      </div>
    </section>
  );
}

function GraphPage({ client, scope, owner, transcriptDrain, onClose }: {
  client: Client;
  scope: Scope;
  owner: ReturnType<typeof createLocalSubagentGraphReadOwner>;
  transcriptDrain: TranscriptDrain;
  onClose: () => void;
}) {
  const [page, setPage] = useState<Exclude<Graph, { status: "unchanged" }> | null>(null);
  const [requests, setRequests] = useState<RequestPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<{ member: Member; row: HTMLButtonElement } | null>(null);
  const following = useRef<ReturnType<typeof followLocalSubagentGraph> | null>(null);
  const selection = useRef<typeof selected>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    heading.current?.focus();
    const continuation = followLocalSubagentGraph({
      client, scope, owner,
      visible: () => document.visibilityState !== "hidden",
      includeRequests: () => true,
      publish(graph, pending, busy, completeFirstPage) {
        setPage(graph);
        setRequests(pending);
        setLoading(busy);
        const member = selection.current?.member;
        if (member && (!graph || graph.status === "unavailable" ||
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
    following.current?.refresh();
  }

  return (
    <div className="space-y-3 border-l border-zinc-700 pl-3"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <h3 ref={heading} tabIndex={-1} className="text-sm font-medium">Local subagents</h3>
      <button type="button" className={button} aria-disabled={loading} onClick={() => { if (!loading) void following.current?.graph(null); }}>
        Reload subagents
      </button>
      <p role="status" className="text-sm text-zinc-400">
        {loading ? "Loading local subagents…" :
          page?.status === "stale" ? "The subagent graph changed. Reload to continue." :
          page?.status === "unavailable" ? "The local subagent graph is unavailable." :
          page?.status === "available" && page.children.length === 0 ? "No attached subagents in this page." : ""}
      </p>
      {page ? (
        <button type="button" className={button}
          aria-disabled={loading || page.status !== "available" || !page.next}
          onClick={() => { if (!loading && page.status === "available" && page.next) void following.current?.graph(page.next); }}>
          Next subagents
        </button>
      ) : null}
      {page?.status === "available" ? (
        <>
          {page.root.seal === "stopped" ? (
            <p className="text-sm text-zinc-400">Stop requested. New subagent admissions are closed.</p>
          ) : null}
          <ul aria-label="Attached local subagents" className="space-y-2">
            {page.children.map((member) => (
              <li key={member.delegationId} className="flex flex-wrap items-center gap-2">
                <button type="button" className={button} disabled={loading}
                  aria-pressed={selected?.member.delegationId === member.delegationId && sameScope(selected.member.scope, member.scope)}
                  onClick={(event) => {
                    if (selected?.member.delegationId === member.delegationId && sameScope(selected.member.scope, member.scope)) closeChild();
                    else {
                      const childSelection = { member, row: event.currentTarget };
                      selection.current = childSelection;
                      setSelected(childSelection);
                    }
                  }}>
                  Transcript <span className="break-all font-mono">{member.scope.turnId}</span>
                </button>
                <span className="text-xs text-zinc-400">{evidence[member.executionEvidence]}</span>
                {member.resultState !== null ? (
                  <span className="text-xs text-zinc-400">{resultDelivery[member.resultState]}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {selected ? (
        <ChildTranscript key={JSON.stringify([selected.member.delegationId, selected.member.scope])}
          client={client} root={scope} child={selected.member} drain={transcriptDrain}
          sequenceHint={page?.status === "available" ? page.children.find((child) =>
            child.delegationId === selected.member.delegationId && sameScope(child.scope, selected.member.scope))?.sequence : undefined}
          onClose={closeChild} />
      ) : null}
      <LocalSubagentRequests page={page?.status === "available" && requests?.revision === page.revision ? requests : null}
        suppressed={page?.status === "available" && (page.root.seal === "stopped" ||
          ["attempt_terminal", "completed", "failed", "interrupted"].includes(page.root.executionEvidence))}
        rootTurnId={scope.turnId} loading={loading} buttonClassName={button}
        load={(after) => { void following.current?.requests(after); }} />
    </div>
  );
}

function ChildTranscript({ client, root, child, drain, sequenceHint, onClose }: {
  client: Client;
  root: Scope;
  child: Member;
  drain: TranscriptDrain;
  sequenceHint: number | undefined;
  onClose: () => void;
}) {
  const [projection, setProjection] = useState(() => createLifecycleProjection(child.scope.turnId));
  const accepted = useRef(projection);
  const attempted = useRef({ hint: 0, afterSequence: 0 });
  const [atEnd, setAtEnd] = useState(false);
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
          setAtEnd(page.nextSequence === null);
          if (page.nextSequence === null || hint === undefined || next.lastSequence >= hint) break;
        }
        outcome = "ready";
      } catch {
        if (!request.signal.aborted) {
          accepted.current = createLifecycleProjection(turnId);
          setProjection(accepted.current);
          setAtEnd(false);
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
    <section aria-label="Child transcript" className="space-y-3 border-l border-zinc-700 pl-3"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <h4 ref={heading} tabIndex={-1} className="text-sm font-medium">Child transcript</h4>
      <button type="button" className={button} onClick={onClose}>Back to subagents</button>
      <button type="button" className={button} aria-disabled={loading}
        onClick={() => { if (!loading) load(sequenceHint); }}>
        {state === "unavailable" ? "Retry transcript" : atEnd ? "Refresh transcript" : "Load more transcript"}
      </button>
      <p role="status" className="text-sm text-zinc-400">
        {loading ? "Loading child transcript…" :
          state === "unavailable" ? "The child transcript is unavailable." :
          state === "ready" && sequenceHint !== undefined && sequenceHint > projection.lastSequence
            ? "More saved child events remain to load." :
          state === "ready" && atEnd ? projection.lastSequence === 0
            ? "No saved child events yet." : "End of saved child events." : ""}
      </p>
      {projection.lastSequence > 0 ? <CanonicalWorkflowSurface projection={projection} /> : null}
      {assistantText ? (
        <ChatMessage message={{ id: child.scope.turnId, role: "assistant", content: assistantText }} />
      ) : null}
      {terminal && terminal.state !== "completed" ? (
        <p role="status">{terminal.content || (terminal.state === "failed_runtime" ? "Child turn failed." : "Child turn interrupted.")}</p>
      ) : null}
    </section>
  );
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.workspaceId === right.workspaceId && left.threadId === right.threadId &&
    left.runId === right.runId && left.turnId === right.turnId && left.runAttemptId === right.runAttemptId;
}
