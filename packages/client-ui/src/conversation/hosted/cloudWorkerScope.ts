import {
  createAppServerLifecycleClient,
  RunIdSchema,
  TurnScopeBootstrapSchema,
  type AppServerClient,
} from "@legioncode/sdk";
import {
  runIdFromTurnId,
  turnIdFromRunId,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type HostedSession,
} from "@repo/platform-protocol";

export type WorkerBinding = Pick<HostedSession,
  "id" | "userId" | "workspaceId" | "threadId" | "activeRunId" | "latestRunId">;

// turn/scope authorizes the session and run against the signed-in principal and
// returns only a durable admission. Never derive a turn from a previous terminal.
export async function readWorkerScope(client: AppServerClient, worker: WorkerBinding, signal: AbortSignal) {
  const runId = RunIdSchema.parse(worker.activeRunId ?? worker.latestRunId);
  if (worker.latestRunId && worker.latestRunId !== runId) throw new Error("Worker run changed");
  const query = { sessionId: worker.id, runId };
  const value = await client.getTurnScope(query, signal);
  signal.throwIfAborted();
  if (!value) return null;
  const scope = TurnScopeBootstrapSchema.parse(value);
  if (scope.workspaceId !== worker.workspaceId || scope.threadId !== worker.threadId ||
      runIdFromTurnId(scope.turnId) !== runId) throw new Error("Worker scope changed");
  return { ...query, ...scope };
}

export type WorkerScope = NonNullable<Awaited<ReturnType<typeof readWorkerScope>>>;

// Historical reports have no live tail or interrupt authority. A subsequent
// message can reuse the run, so require the immutable dispatch admission.
export async function originalWorkerScope(client: AppServerClient, worker: HostedSession, signal: AbortSignal): Promise<WorkerScope> {
  const d = worker.dispatch;
  if (!d || d.owner !== worker.userId || worker.archivedAt || !worker.threadId || !worker.workspaceId)
    throw new Error("Worker unavailable");
  const query = { sessionId: worker.id, runId: d.runId };
  const value = await client.getTurnScope({ ...query, originalRequestId: d.requestId }, signal);
  signal.throwIfAborted();
  const scope = TurnScopeBootstrapSchema.parse(value);
  if (scope.workspaceId !== worker.workspaceId || scope.threadId !== worker.threadId ||
      scope.turnId !== turnIdFromRunId(d.runId, d.requestId) || scope.revisionOfTurnId ||
      scope.continuationOfTurnId || scope.originalPromptId) throw new Error("Original worker scope changed");
  return { ...query, ...scope };
}

export function workerLifecycle(client: AppServerClient, scope: WorkerScope, userId: string) {
  return createAppServerLifecycleClient({
    async replayLifecycleEvents(request, options) {
      if (request.turnId !== scope.turnId) throw new Error("Worker turn changed");
      const page = await client.replayLifecycleEvents(request, options);
      const recovery = page.recovery;
      if (recovery && (recovery.userId !== userIdFromExternalId(userId) ||
          recovery.workspaceId !== workspaceIdFromExternalId(scope.workspaceId) ||
          recovery.sessionId !== scope.sessionId || recovery.runId !== scope.runId)) {
        throw new Error("Worker recovery scope changed");
      }
      // SDK ordering checks the thread, turn and attempt on both events and recovery.
      return page;
    },
  });
}
