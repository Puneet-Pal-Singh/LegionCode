import { validLocalRoster } from "../workflow/local-subagent-roster.js";
import { AppServerClientError, type AppServerClient } from "./app-server-client.js";
import { AppServerTransportError } from "./app-server-http-transport.js";

type Client = Pick<AppServerClient, "readLocalSubagentGraph" | "readLocalSubagentRequests">;
type GraphParams = Parameters<Client["readLocalSubagentGraph"]>[0];
type RequestParams = Parameters<Client["readLocalSubagentRequests"]>[0];
type Graph = Awaited<ReturnType<Client["readLocalSubagentGraph"]>>;
type Requests = Awaited<ReturnType<Client["readLocalSubagentRequests"]>>;
type Scope = Omit<GraphParams, "after" | "limit" | "validator" | "includeRequests">;
type GraphPage = Extract<Graph, { status: "available" }>;
type RequestPage = Extract<Requests, { status: "available" }>;
type Action =
  | { kind: "follow" }
  | { kind: "graph"; after: GraphParams["after"] }
  | { kind: "requests"; after: RequestParams["after"] };

const pollMs = 2_000;

function rejectsGraphOptions(error: unknown): boolean {
  return error instanceof AppServerClientError && error.method === "thread/subagentGraph" &&
    error.code === "server_error" && error.serverCode === "invalid_request" &&
    error.serverError?.code === "invalid_request" && error.serverError.message === "App Server request is invalid" &&
    (error.serverError.statusCode ?? 400) === 400;
}

function canRetry(error: unknown): boolean {
  if (!(error instanceof AppServerClientError)) return false;
  if (error.code === "server_error") return error.serverCode === "server_unavailable";
  const cause = error.cause;
  return error.code === "transport" && cause instanceof AppServerTransportError &&
    (cause.code === "timeout" || (cause.code === "transport" && cause.statusCode === undefined));
}

function validGraph(page: GraphPage, scope: Scope, after: GraphParams["after"]): boolean {
  const root = page.root.scope;
  const { children, next, revision } = page;
  return validLocalRoster(page) && root.workspaceId === scope.workspaceId && root.threadId === scope.threadId &&
    root.runId === scope.runId && root.turnId === scope.turnId && root.runAttemptId === scope.runAttemptId &&
    new Set(children.map((child) => child.delegationId)).size === children.length &&
    children.every((child, index) => child.scope.workspaceId === scope.workspaceId &&
      child.scope.turnId !== scope.turnId &&
      child.scope.turnId > (children[index - 1]?.scope.turnId ?? after?.turnId ?? "")) &&
    (!after || revision === after.revision) &&
    (!next || (next.root === scope.turnId && next.attemptId === scope.runAttemptId &&
      next.revision === revision && next.turnId === children.at(-1)?.scope.turnId));
}

function validRequests(page: RequestPage, graph: GraphPage, after: RequestParams["after"]): boolean {
  const { requests, revision, next } = page;
  const scope = graph.root.scope;
  const tail = requests.at(-1);
  return revision === graph.revision && (!after || after.revision === revision) &&
    requests.every((request, index) => {
      const previous = requests[index - 1] ?? after;
      return !previous || request.turnId > previous.turnId ||
        (request.turnId === previous.turnId && request.sequence > previous.sequence);
    }) && (!next || (next.root === scope.turnId && next.attemptId === scope.runAttemptId &&
      next.revision === revision && tail?.turnId === next.turnId && tail.sequence === next.sequence));
}

/** Keep this owner across inspector reopenings so an uncancellable HTTP read can drain. */
export function createLocalSubagentGraphReadOwner() {
  let busy = false;
  return {
    async run(operation: () => Promise<void>) {
      if (busy) return false;
      busy = true;
      try {
        await operation();
        return true;
      } finally {
        busy = false;
      }
    },
  };
}

export function followLocalSubagentGraph(options: {
  client: Client;
  scope: Scope;
  owner: ReturnType<typeof createLocalSubagentGraphReadOwner>;
  visible: () => boolean;
  includeRequests: () => boolean;
  publish: (graph: Exclude<Graph, { status: "unchanged" }> | null, requests: RequestPage | null, loading: boolean, completeFirstPage: boolean) => void;
}) {
  const { client, scope, owner, visible, includeRequests, publish } = options;
  let graph: Exclude<Graph, { status: "unchanged" }> | null = null;
  let graphAfter: GraphParams["after"] = null;
  let first: GraphPage | null = null;
  let requests: RequestPage | null = null;
  let manualRequests = false;
  let requestAfter: RequestParams["after"] = null;
  let legacy = false;
  let stopped = false;
  let paused = false;
  let failures = 0;
  let requestFailures = 0;
  let pending: Action | undefined;
  let generation = 0;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publishPage(loading: boolean) {
    publish(graph, requests, loading, graph?.status === "available" && !graphAfter && !graph.next);
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!stopped && (!paused || pending) && visible()) timer = setTimeout(() => {
      const action = pending ?? { kind: "follow" };
      pending = undefined;
      void read(action);
    }, delay);
  }

  async function read(action: Action) {
    if (stopped || !visible()) return;
    if (action.kind !== "follow") {
      pending = undefined;
      paused = false;
      failures = 0;
      requestFailures = 0;
    }
    if (paused) return;
    clearTimeout(timer);
    const ran = await owner.run(async () => {
      const current = generation;
      const live = () => !stopped && current === generation && visible();
      if (!live()) return;
      if (action.kind !== "follow") publishPage(true);
      try {
        if (action.kind !== "requests") {
          const after = action.kind === "graph" ? action.after : graphAfter;
          const cached = first;
          const combined = !legacy && includeRequests();
          const sameMode = (cached?.pendingRequests !== undefined) === combined;
          const validator = !after && !legacy
            ? (sameMode && !cached?.next ? cached?.validator ?? null : null)
            : undefined;
          const params = { ...scope, after, limit: 24 };
          let next: Graph;
          let retried = false;
          try {
            next = await client.readLocalSubagentGraph({
              ...params,
              ...(validator === undefined ? {} : { validator }),
              ...(combined ? { includeRequests: true } : {}),
            });
          } catch (error) {
            if (!live()) return;
            if ((!combined && validator === undefined) || !rejectsGraphOptions(error)) throw error;
            first = graph = requests = null;
            graphAfter = requestAfter = null;
            publishPage(true);
            retried = true;
            next = await client.readLocalSubagentGraph(params);
          }
          if (!live()) return;
          if (next.status === "unchanged") {
            if (!cached || retried || !validator || next.validator !== validator || next.revision !== cached.revision)
              throw new Error("Unexpected unchanged subagent graph");
            next = cached;
          }
          if (next.status === "available") {
            if (next.revision < revision) {
              publishPage(false);
              return;
            }
            if (!validGraph(next, scope, after))
              throw new Error("Invalid subagent graph page");
            if ((next.pendingRequests !== undefined) !== (combined && !retried) ||
                (next.pendingRequests?.status === "available" && !validRequests(next.pendingRequests, next, null)))
              throw new Error("Invalid embedded subagent request page");
            revision = next.revision;
            if (retried) legacy = true;
            if (!after) first = next;
            graphAfter = after;
          } else {
            first = null;
            graphAfter = null;
          }
          graph = next;
        }

        if (graph?.status !== "available" || requests?.revision !== graph.revision) {
          requests = null;
          requestAfter = null;
          manualRequests = false;
        }
        const actionable = graph?.status === "available" && graph.root.seal !== "stopped" &&
          ["bound", "started"].includes(graph.root.executionEvidence);
        if (!actionable) {
          requests = null;
          requestAfter = null;
          manualRequests = false;
        }
        if (graph?.status === "available" && actionable && includeRequests() &&
            action.kind !== "requests" && !legacy) {
          const embedded = graph.pendingRequests;
          if (embedded?.status !== "available") {
            requests = null;
            requestAfter = null;
            manualRequests = false;
          } else if (!manualRequests) {
            requests = embedded;
          }
        }
        if (graph?.status === "available" && actionable && includeRequests() && requestFailures < 3 &&
            (legacy || action.kind === "requests")) {
          const after = action.kind === "requests" ? action.after : requestAfter;
          try {
            const next = await client.readLocalSubagentRequests({ ...scope, after, limit: 32 });
            if (!live()) return;
            requestFailures = 0;
            if (includeRequests()) {
              requests = next.status === "available" && validRequests(next, graph, after) ? next : null;
              requestAfter = requests ? after : null;
              manualRequests = requests !== null && action.kind === "requests";
            }
          } catch (error) {
            if (!live()) return;
            // A request-only outage cannot invalidate an already authorized graph.
            // Unknown failures and authorization errors still clear the whole view.
            if (!canRetry(error)) throw error;
            requests = null;
            requestAfter = null;
            manualRequests = false;
            requestFailures++;
          }
        }
        failures = 0;
        // Historic turns mount their roster inline. A fully settled page can
        // be replayed on demand without polling once per turn forever.
        const terminal = (member: Pick<GraphPage["root"], "executionEvidence">) =>
          ["completed", "failed", "interrupted", "evicted"].includes(member.executionEvidence);
        paused = graph?.status === "available" && terminal(graph.root) && graph.children.every(terminal);
        publishPage(false);
      } catch (error) {
        if (!live()) return;
        first = requests = null;
        graphAfter = requestAfter = null;
        graph = { status: "unavailable" };
        failures++;
        paused = !canRetry(error) || failures >= 3;
        if (paused) pending = undefined;
        publishPage(false);
      }
    });
    if (!ran && action.kind !== "follow" && !pending) pending = action;
    schedule(ran && pending ? 0 : pollMs * 2 ** Math.max(failures, requestFailures < 3 ? requestFailures : 0));
  }

  return {
    graph: (after: GraphParams["after"]) => read({ kind: "graph", after }),
    requests: (after: RequestParams["after"]) => read({ kind: "requests", after }),
    refresh: () => schedule(0),
    visibilityChanged() {
      generation++;
      pending = undefined;
      if (visible()) {
        paused = false;
        failures = requestFailures = 0;
      }
      schedule(0);
    },
    close() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
