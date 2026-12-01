import { EventIdSchema, type LocalWorkspaceGrant, type LifecycleEvent } from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { LOCAL_USER_ID } from "./local-threads.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import type { LocalLifecycleReplay } from "./local-lifecycle-replay.js";
import { AppServerOperationError } from "./server.js";
import type {
  LocalSubagentGraphParams, LocalSubagentGraphResult,
  LocalSubagentRequestsParams, LocalSubagentRequestsResult,
  LocalSubagentLifecycleEventsParams, LocalSubagentLifecycleEventChunkParams,
} from "./local-subagent-graph-schema.js";

type GraphStore = LocalPersistence["childResults"];
type Scope = Omit<Parameters<GraphStore["resolveGraphRoot"]>[0], "userId">;

export class LocalSubagentGraphReads {
  constructor(
    private readonly workspace: Pick<LocalWorkspaceService, "getAuthorized">,
    private readonly graph: Pick<GraphStore, "resolveGraphRoot" | "readGraph" | "readGraphPendingRequests" | "resolveGraphTranscript">,
    private readonly lifecycle: Pick<LocalLifecycleReplay, "replayScoped" | "readChunkScoped">,
  ) {}

  async readGraph({ limit, after, ...scope }: LocalSubagentGraphParams): Promise<LocalSubagentGraphResult> {
    return this.read(scope, async (input) => {
      const page = await this.graph.readGraph(input, { limit, after: after && { ...after, epoch: input.rootEpoch } });
      if (page.status !== "available") return { status: page.status };
      return {
        status: page.status,
        revision: page.revision,
        root: { ...member(page.root.scope, page.root), seal: page.root.seal },
        children: page.children.map((child) => ({
          ...member(child.binding.child, child),
          delegationId: child.binding.delegationId,
          resultState: child.result?.state ?? null,
        })),
        next: page.next && publicCursor(page.next),
      };
    });
  }

  async readRequests({ limit, after, ...scope }: LocalSubagentRequestsParams): Promise<LocalSubagentRequestsResult> {
    return this.read(scope, async (input) => {
      const page = await this.graph.readGraphPendingRequests(input, { limit, after: after && { ...after, epoch: input.rootEpoch } });
      if (page.status !== "available") return { status: page.status };
      return {
        status: page.status, revision: page.revision, coverage: page.coverage, requests: page.requests,
        next: page.next && { ...publicCursor(page.next), sequence: page.next.sequence },
      };
    });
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
      validate: (event: LifecycleEvent) => {
        if (event.turnId !== scope.turnId || event.threadId !== scope.threadId ||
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
    operation: (input: Extract<ReturnType<GraphStore["resolveGraphRoot"]>, { status: "available" }>["input"]) => Promise<T>,
  ): Promise<T | { status: "unavailable" }> {
    const grant = await this.workspace.getAuthorized(scope.workspaceId);
    if (!grant || grant.workspaceId !== scope.workspaceId || grant.readiness !== "ready") throw notFound();
    try {
      const resolved = this.graph.resolveGraphRoot({ ...scope, userId: LOCAL_USER_ID });
      if (resolved.status === "not_found") throw notFound();
      return resolved.status === "available" ? await operation(resolved.input) : { status: "unavailable" };
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(503, "server_unavailable", "Local subagent data is unavailable");
    } finally {
      await this.assertCurrentGrant(grant);
    }
  }

  private async assertCurrentGrant(grant: LocalWorkspaceGrant): Promise<void> {
    const current = await this.workspace.getAuthorized(grant.workspaceId);
    if (!current || current.readiness !== "ready" || current.workspaceId !== grant.workspaceId ||
        current.repositoryIdentity !== grant.repositoryIdentity || current.grantedAt !== grant.grantedAt)
      throw notFound();
  }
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
