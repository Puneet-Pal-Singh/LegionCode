import { useEffect, useId, useRef, useState } from "react";
import {
  applyConversationLifecycleEvent, applyConversationLifecycleRecovery, createLifecycleProjection, type AppServerClient,
} from "@legioncode/sdk";
import { buildLifecycleTerminalViewModel } from "../chat-interface/LifecycleTerminalViewModel.js";
import { ChatMessage } from "../ChatMessage.js";
import { CanonicalWorkflowSurface } from "./CanonicalWorkflowSurface.js";

type Client = Pick<AppServerClient, "readLocalSubagentGraph" | "replayLocalSubagentLifecycleEvents">;
type GraphParams = Parameters<Client["readLocalSubagentGraph"]>[0];
type Graph = Awaited<ReturnType<Client["readLocalSubagentGraph"]>>;
type Member = Extract<Graph, { status: "available" }>["children"][number];
type Scope = Omit<GraphParams, "after" | "limit">;

const button = "rounded border border-zinc-700 px-2 py-1 text-sm text-zinc-200 hover:border-zinc-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50";
const evidence: Record<Member["executionEvidence"], string> = {
  bound: "Attached",
  started: "Started",
  attempt_terminal: "Attempt ended",
  completed: "Completed",
  failed: "Failed",
  interrupted: "Interrupted",
};

export function LocalSubagentInspector({ client, scope }: { client: Client; scope: Scope }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section aria-label="Local subagents" className="space-y-2">
      <button type="button" aria-expanded={open} aria-controls={id} className={button}
        onClick={() => setOpen((value) => !value)}>
        {open ? "Close local subagents" : "Inspect local subagents"}
      </button>
      <div id={id} hidden={!open}>
        {open ? <GraphPage key={JSON.stringify(scope)} client={client} scope={scope} /> : null}
      </div>
    </section>
  );
}

function GraphPage({ client, scope }: { client: Client; scope: Scope }) {
  const [page, setPage] = useState<Graph | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Member | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => active.current?.abort();
  }, [client]);

  async function load(after: GraphParams["after"]) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setLoading(true);
    try {
      const next = await client.readLocalSubagentGraph({ ...scope, after, limit: 24 });
      if (request.signal.aborted) return;
      if (next.status === "available" &&
          (!sameScope(next.root.scope, scope) ||
            next.children.some((child) => child.scope.workspaceId !== scope.workspaceId ||
              child.scope.turnId === scope.turnId) ||
            new Set(next.children.map((child) => child.scope.turnId)).size !== next.children.length ||
            new Set(next.children.map((child) => child.delegationId)).size !== next.children.length ||
            (after && next.revision !== after.revision) ||
            (next.next && (next.next.root !== scope.turnId || next.next.attemptId !== scope.runAttemptId ||
              next.next.revision !== next.revision || next.next.turnId !== next.children.at(-1)?.scope.turnId ||
              (after && next.next.turnId <= after.turnId))))) {
        setPage({ status: "unavailable" });
      } else {
        setPage(next);
      }
      setSelected(null);
    } catch {
      if (!request.signal.aborted) {
        setPage({ status: "unavailable" });
        setSelected(null);
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="space-y-3 border-l border-zinc-700 pl-3">
      <button type="button" className={button} aria-disabled={loading} onClick={() => { if (!loading) void load(null); }}>
        {page ? "Reload subagents" : "Load subagents"}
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
          onClick={() => { if (!loading && page.status === "available" && page.next) void load(page.next); }}>
          Next subagents
        </button>
      ) : null}
      {page?.status === "available" ? (
        <>
          <ul aria-label="Attached local subagents" className="space-y-2">
            {page.children.map((member) => (
              <li key={member.delegationId} className="flex flex-wrap items-center gap-2">
                <button type="button" className={button} disabled={loading}
                  aria-pressed={selected?.delegationId === member.delegationId}
                  onClick={() => setSelected((current) => current?.delegationId === member.delegationId ? null : member)}>
                  Transcript <span className="break-all font-mono">{member.scope.turnId}</span>
                </button>
                <span className="text-xs text-zinc-400">{evidence[member.executionEvidence]}</span>
              </li>
            ))}
          </ul>
          {selected ? (
            <ChildTranscript key={`${selected.delegationId}:${selected.scope.runAttemptId}`}
              client={client} root={scope} child={selected} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function ChildTranscript({ client, root, child }: { client: Client; root: Scope; child: Member }) {
  const [projection, setProjection] = useState(() => createLifecycleProjection(child.scope.turnId));
  const [cursor, setCursor] = useState<number | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => active.current?.abort();
  }, [client]);

  async function load() {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setState("loading");
    try {
      const { threadId, turnId, runId, runAttemptId } = child.scope;
      const page = await client.replayLocalSubagentLifecycleEvents({
        ...root, child: { threadId, turnId, runId, runAttemptId, delegationId: child.delegationId },
        afterSequence: cursor, limit: 40,
      }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (page.events.some((event, index) => event.turnId !== turnId || event.threadId !== threadId ||
          event.runAttemptId !== runAttemptId || event.sequence !== (cursor ?? 0) + index + 1) ||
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
  }

  const terminal = buildLifecycleTerminalViewModel(projection);
  const assistantText = projection.assistantText || (terminal?.state === "completed" ? terminal.content : "");
  const finished = state === "ready" && cursor === null;

  return (
    <section aria-label="Child transcript" className="space-y-3 border-l border-zinc-700 pl-3">
      <button type="button" className={button} aria-disabled={state === "loading" || finished}
        onClick={() => { if (state !== "loading" && !finished) void load(); }}>
        {projection.lastSequence === 0 ? "Load child transcript" : "Load more transcript"}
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
