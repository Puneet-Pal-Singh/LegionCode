import { EventIdSchema, type LocalWorkspaceGrant } from "@repo/platform-protocol";
import type { LocalPersistence } from "@repo/event-store/local";
import { LOCAL_USER_ID } from "./local-threads.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import { AppServerOperationError } from "./server.js";
import type {
  LocalSubagentGraphParams, LocalSubagentGraphResult,
  LocalSubagentRequestsParams, LocalSubagentRequestsResult,
} from "./local-subagent-graph-schema.js";

type GraphStore = LocalPersistence["childResults"];
type Scope = Omit<Parameters<GraphStore["resolveGraphRoot"]>[0], "userId">;

export class LocalSubagentGraphReads {
  constructor(
    private readonly workspace: Pick<LocalWorkspaceService, "getAuthorized">,
    private readonly graph: Pick<GraphStore, "resolveGraphRoot" | "readGraph" | "readGraphPendingRequests">,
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
