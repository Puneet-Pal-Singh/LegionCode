import type { LocalWorkerRepliesRequest } from "./protocol.js";
import { randomBytes } from "node:crypto";
import { APP_SERVER_PROTOCOL_VERSION, appServerJsonByteLength, EventIdSchema, type LifecycleEvent } from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { LOCAL_USER_ID } from "./local-threads.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import type { LocalLifecycleReplay } from "./local-lifecycle-replay.js";
import { AppServerOperationError } from "./server.js";
import {
  LOCAL_SUBAGENT_EMBEDDED_REQUEST_LIMIT, LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES,
  LocalSubagentGraphResultSchema, type LocalSubagentGraphParams, type LocalSubagentGraphResult,
  type LocalSubagentRequestsParams, type LocalSubagentRequestsResult,
  type LocalSubagentLifecycleEventsParams, type LocalSubagentLifecycleEventChunkParams,
} from "./local-subagent-graph-schema.js";

type GraphStore = LocalPersistence["childResults"];
type Scope = Omit<Parameters<GraphStore["resolveGraphRoot"]>[0], "userId">;

type GraphInput = Extract<ReturnType<GraphStore["resolveGraphRoot"]>, { status: "available" }>["input"];
type PageValidator = {
  key: string;
  revision: number;
  isCurrent: () => boolean;
  expires: number;
};
const validatorLifetimeMs = 30_000;
const validatorCapacity = 128;

type GraphReader = Pick<GraphStore, "resolveGraphRoot" | "readGraph" | "readGraphPendingRequests" | "resolveGraphTranscript" | "readNestedReply">;
// The HTTP adapter is request-scoped. The graph owner lives for the Local server.
const validatorsByGraph = new WeakMap<GraphReader, Map<string, PageValidator>>();

export class LocalSubagentGraphReads {
  private readonly validators: Map<string, PageValidator>;

  constructor(
    private readonly workspace: Pick<LocalWorkspaceService, "openSubagentReadGrant">,
    private readonly graph: GraphReader,
    private readonly lifecycle: Pick<LocalLifecycleReplay, "replayScoped" | "readChunkScoped">,
  ) {
    const existing = validatorsByGraph.get(graph);
    this.validators = existing ?? new Map();
    if (!existing) validatorsByGraph.set(graph, this.validators);
  }

  async readGraph({ limit, after, validator, includeRequests, ...scope }: LocalSubagentGraphParams): Promise<LocalSubagentGraphResult> {
    const prior = !after && validator ? this.validators.get(validator) : undefined;
    let accepted: PageValidator | undefined;
    let grantIsCurrent: (() => boolean) | undefined;
    const page = await this.read<LocalSubagentGraphResult>(scope, async (input, isCurrent) => {
      grantIsCurrent = isCurrent;
      const { userId, workspaceId, threadId, runId, turnId, runAttemptId } = input.root;
      const key = JSON.stringify([userId, workspaceId, threadId, runId, turnId, runAttemptId, input.rootEpoch, limit, includeRequests === true]);
      const result = await this.graph.readGraph(input, {
        limit, after: after && { ...after, epoch: input.rootEpoch },
        unchangedRevision: prior?.key === key && this.validatorIsCurrent(prior) ? prior.revision : undefined,
      }, includeRequests ? LOCAL_SUBAGENT_EMBEDDED_REQUEST_LIMIT : undefined);
      if (result.status === "unchanged" && validator)
        return { status: "unchanged", validator, revision: result.revision };
      if (result.status !== "available") return { status: result.status === "unchanged" ? "unavailable" : result.status };
      if (!after && !result.next && validator !== undefined)
        accepted = { key, revision: result.revision, isCurrent, expires: performance.now() + validatorLifetimeMs };
      const page = result;
      return LocalSubagentGraphResultSchema.parse({
        status: page.status,
        revision: page.revision,
        root: { ...member(page.root.scope, page.root), seal: page.root.seal },
        nested: page.children.flatMap(({ binding, nested }) => {
          // Preserve the store's admission boundary before flattening. A row
          // cannot claim a sibling's assignment even if both are on this page.
          if (nested.some(entry => entry.ownerTurnId !== binding.child.turnId))
            throw new Error("Mismatched nested worker assignment");
          return nested;
        }),
        children: page.children.map((child) => ({
          ...member(child.binding.child, child),
          delegationId: child.binding.delegationId,
          worker: child.binding.worker,
          name: child.name,
          modelId: child.modelId,
          reasoningEffort: child.reasoningEffort,
          startedAt: child.startedAt,
          settledAt: child.settledAt,
          resultState: child.result?.state ?? null,
        })),
        next: page.next && publicCursor(page.next),
        ...(page.pendingRequests === undefined ? {} : { pendingRequests: publicRequests(page.pendingRequests) }),
      });
    });
    if (grantIsCurrent) requireCurrentGrant(grantIsCurrent());
    if (page.status === "unchanged") {
      if (prior && this.validatorIsCurrent(prior)) return page;
      return this.readGraph({ ...scope, limit, after, includeRequests, validator: null });
    }
    if (page.status !== "available") return page;
    if (!accepted || !this.validatorIsCurrent(accepted)) return fitHistory(page);
    for (const [token, entry] of this.validators) {
      if (!this.validatorIsCurrent(entry)) this.validators.delete(token);
    }
    if (this.validators.size >= validatorCapacity) {
      const oldest = this.validators.keys().next().value;
      if (oldest !== undefined) this.validators.delete(oldest);
    }
    const token = randomBytes(24).toString("hex");
    this.validators.set(token, accepted);
    return fitHistory({ ...page, validator: token });
  }

  private validatorIsCurrent(value: PageValidator): boolean {
    return performance.now() < value.expires && value.isCurrent();
  }

  async readRequests({ limit, after, ...scope }: LocalSubagentRequestsParams): Promise<LocalSubagentRequestsResult> {
    return this.read(scope, async (input) => {
      const page = await this.graph.readGraphPendingRequests(input, { limit, after: after && { ...after, epoch: input.rootEpoch } });
      return publicRequests(page);
    });
  }

  async readWorkerReplies({ transcript, turnId, runAttemptId, delegationId, childTurnIds }: LocalWorkerRepliesRequest) {
    const { child, ...root } = transcript;
    const result = await this.read(root, async input => {
      const authorization = this.transcriptScope(input, child);
      const reply = this.graph.readNestedReply(input, authorization.scope, child.delegationId, delegationId, childTurnIds[0]!);
      await authorization.reauthorize();
      return { transcript, turnId, runAttemptId, delegationId, replies: reply ? [reply] : [] };
    });
    if ("status" in result) throw notFound();
    return result;
  }

  async replayLifecycleEvents({ child, afterSequence, limit, ...root }: LocalSubagentLifecycleEventsParams) {
    const result = await this.read(root, async (input) => {
      const scope = this.transcriptScope(input, child);
      return this.lifecycle.replayScoped({ turnId: child.turnId, afterSequence, limit }, scope, "turn/subagentLifecycleEvents");
    });
    if ("status" in result) throw notFound();
    return result;
  }

  async readLifecycleEventChunk({ child, eventId, sequence, sha256, offset, limit, ...root }: LocalSubagentLifecycleEventChunkParams) {
    const result = await this.read(root, async (input) => {
      const scope = this.transcriptScope(input, child);
      return this.lifecycle.readChunkScoped({ turnId: child.turnId, eventId, sequence, sha256, offset, limit }, scope);
    });
    if ("status" in result) throw notFound();
    return result;
  }

  private transcriptScope(input: Parameters<GraphStore["resolveGraphTranscript"]>[0], child: LocalSubagentLifecycleEventsParams["child"]) {
    const { delegationId, ...selector } = child;
    const scope = { ...selector, userId: input.root.userId, workspaceId: input.root.workspaceId };
    const resolve = () => this.graph.resolveGraphTranscript(input, scope, delegationId);
    const admitted = resolve();
    if (!admitted) throw notFound();
    return {
      scope,
      validate: (event: LifecycleEvent) => {
        if (event.producer.kind !== "runtime_kernel" || event.turnId !== scope.turnId || event.threadId !== scope.threadId ||
            event.runAttemptId !== scope.runAttemptId || event.producer.id !== admitted.workerId)
          throw new AppServerOperationError(503, "server_unavailable", "Local child history does not match its admission");
      },
      reauthorize: async () => {
        const current = resolve();
        if (!current || current.bindingId !== admitted.bindingId || current.workerId !== admitted.workerId) throw notFound();
      },
    };
  }

  private async read<T>(
    scope: Scope,
    operation: (input: GraphInput, isCurrent: () => boolean) => Promise<T>,
  ): Promise<T | { status: "unavailable" }> {
    const grant = await this.workspace.openSubagentReadGrant(scope.workspaceId);
    if (!grant?.isCurrent()) throw notFound();
    try {
      const resolved = this.graph.resolveGraphRoot({ ...scope, userId: LOCAL_USER_ID });
      if (resolved.status === "not_found") throw notFound();
      return resolved.status === "available" ? await operation(resolved.input, grant.isCurrent) : { status: "unavailable" };
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(503, "server_unavailable", "Local subagent data is unavailable");
    } finally {
      requireCurrentGrant(await grant.recheck() && grant.isCurrent());
    }
  }
}

// Include the envelope and validator in the byte budget. Preserve membership,
// status and delivery warnings even when the recent activity window must shrink.
function fitHistory(page: Extract<LocalSubagentGraphResult, { status: "available" }>) {
  let result = page;
  for (const keep of [8, 4, 2, 1, 0]) {
    const bytes = appServerJsonByteLength({
      protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "thread/subagentGraph", ok: true, result,
    });
    if (bytes <= LOCAL_SUBAGENT_GRAPH_MAX_RESPONSE_BYTES) break;
    result = { ...page, nested: page.nested.map(entry => ({
      ...entry, inspections: keep ? entry.inspections.slice(-keep) : [],
    })) };
  }
  return result;
}

function requireCurrentGrant(current: boolean): void {
  if (!current) throw notFound();
}

function notFound(): AppServerOperationError {
  return new AppServerOperationError(404, "not_found", "Local subagent scope was not found");
}

function member(
  { workspaceId, threadId, runId, turnId, runAttemptId }: Scope,
  value: Pick<Extract<LocalSubagentGraphResult, { status: "available" }>["root"], "sequence" | "executionEvidence"> & { latestEventId: string | null },
) {
  return {
    scope: { workspaceId, threadId, runId, turnId, runAttemptId },
    sequence: value.sequence,
    latestEventId: EventIdSchema.nullable().parse(value.latestEventId),
    executionEvidence: value.executionEvidence,
  };
}

type Cursor = NonNullable<Extract<LocalSubagentGraphResult, { status: "available" }>["next"]>;
function publicCursor(value: Cursor): Cursor {
  const { root, attemptId, revision, turnId } = value;
  return { root, attemptId, revision, turnId };
}

function publicRequests(page: Awaited<ReturnType<GraphStore["readGraphPendingRequests"]>>): LocalSubagentRequestsResult {
  if (page.status !== "available") return { status: page.status };
  return {
    status: page.status, revision: page.revision, coverage: page.coverage, requests: page.requests,
    next: page.next && { ...publicCursor(page.next), sequence: page.next.sequence },
  };
}
