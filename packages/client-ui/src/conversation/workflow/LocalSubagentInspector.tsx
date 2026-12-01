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
        {current ? <GraphPage client={current.client} scope={current.scope} owner={owner} onClose={close} /> : null}
      </div>
    </section>
  );
}

function GraphPage({ client, scope, owner, onClose }: {
  client: Client;
  scope: Scope;
  owner: ReturnType<typeof createLocalSubagentGraphReadOwner>;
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
      includeRequests: () => selection.current === null,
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
                      setRequests(null);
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
          client={client} root={scope} child={selected.member} onClose={closeChild} />
      ) : (
        <LocalSubagentRequests page={page?.status === "available" && requests?.revision === page.revision ? requests : null}
          suppressed={page?.status === "available" && (page.root.seal === "stopped" ||
            ["attempt_terminal", "completed", "failed", "interrupted"].includes(page.root.executionEvidence))}
          rootTurnId={scope.turnId} loading={loading} buttonClassName={button}
          load={(after) => { void following.current?.requests(after); }} />
      )}
    </div>
  );
}

function ChildTranscript({ client, root, child, onClose }: { client: Client; root: Scope; child: Member; onClose: () => void }) {
  const [projection, setProjection] = useState(() => createLifecycleProjection(child.scope.turnId));
  const [cursor, setCursor] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const active = useRef<AbortController | null>(null);

  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async (afterSequence: number | null) => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setState("loading");
    try {
      const { threadId, turnId, runId, runAttemptId } = child.scope;
      const page = await client.replayLocalSubagentLifecycleEvents({
        ...root, child: { threadId, turnId, runId, runAttemptId, delegationId: child.delegationId },
        afterSequence, limit: 40,
      }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (page.events.some((event, index) => event.turnId !== turnId || event.threadId !== threadId ||
          event.runAttemptId !== runAttemptId || event.sequence !== (afterSequence ?? 0) + index + 1) ||
          page.nextSequence !== (page.events.at(-1)?.sequence ?? null)) {
        throw new Error("Child transcript page does not match its scope");
      }
      setProjection((current) => applyConversationLifecycleRecovery(
        page.events.reduce(applyConversationLifecycleEvent, current), page.recovery,
      ));
      setCursor(page.nextSequence);
      setState("ready");
    } catch {
      if (!request.signal.aborted) {
        setProjection(createLifecycleProjection(child.scope.turnId));
        setCursor(null);
        setState("unavailable");
      }
    }
  }, [client, root, child]);

  useLayoutEffect(() => {
    heading.current?.focus();
    let mounted = true;
    queueMicrotask(() => { if (mounted) void load(null); });
    return () => {
      mounted = false;
      active.current?.abort();
    };
  }, [load]);

  const terminal = buildLifecycleTerminalViewModel(projection);
  const assistantText = projection.assistantText || (terminal?.state === "completed" ? terminal.content : "");
  const finished = state === "ready" && cursor === null;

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
      <button type="button" className={button} aria-disabled={state === "loading" || finished}
        onClick={() => { if (state !== "loading" && !finished) void load(cursor); }}>
        {state === "unavailable" ? "Retry transcript" : "Load more transcript"}
      </button>
      <p role="status" className="text-sm text-zinc-400">
        {state === "loading" ? "Loading child transcript…" :
          state === "unavailable" ? "The child transcript is unavailable." :
          state === "ready" && cursor === null ? projection.lastSequence === 0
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
