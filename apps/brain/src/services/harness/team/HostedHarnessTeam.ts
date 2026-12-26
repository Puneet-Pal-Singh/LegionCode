import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import type { HarnessTeamCommand, HarnessTeamScope } from "@repo/platform-protocol";
import type { Env } from "../../../types/ai";
import { withTranscriptRepository } from "../../sessions/TranscriptPersistenceFactory";
import { createPostgresHostedHarnessControlPlane } from "../PostgresHostedHarnessControlPlane";
import { executeTeam } from "./TeamExecution";
import { admit, openTeamStore } from "./TeamStore";

export function composeHostedHarnessTeam(
  env: Env, userId: string, expectedEnvironmentId: string | null, signal: AbortSignal,
): NonNullable<AppServerComposition["harnessTeam"]> {
  const plane = createPostgresHostedHarnessControlPlane(env, expectedEnvironmentId);
  async function apply(scope: HarnessTeamScope, command?: HarnessTeamCommand) {
    const { workspaceId, environmentId, sessionId } = scope;
    const context = { workspaceId, environmentId, userId, signal };
    await plane.within(context, async () => undefined);
    const session = await withTranscriptRepository(env, repository =>
      repository.findSessionScope(userId, { sessionId }));
    if (!session || session.id !== sessionId || session.userId !== userId || session.workspaceId !== workspaceId)
      throw new AppServerOperationError(404, "not_found", "Conversation unavailable in this workspace.");
    if (!env.EDIT_ARTIFACTS)
      throw new AppServerOperationError(503, "server_unavailable", "Team storage unavailable.", undefined, false);
    const store = await openTeamStore(env.EDIT_ARTIFACTS, userId, scope);
    const owner = crypto.randomUUID();
    signal.throwIfAborted();
    let entries = await store.update(command ? items => admit(items, command, owner) : undefined);
    if (entries.some(item => item.lease?.owner === owner)) {
      // Keep the HTTP request alive through all phases. Independent reads and
      // stops use the same session object without taking its execution lease.
      await executeTeam(store, owner, plane, context);
      entries = await store.update();
    }
    return { runs: entries.map(entry => entry.run) };
  }
  async function handle(scope: HarnessTeamScope, command?: HarnessTeamCommand) {
    try {
      return await apply(scope, command);
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      throw new AppServerOperationError(503, "server_unavailable",
        "Team state unavailable. Read the conversation before submitting more work.", undefined, false);
    }
  }
  return {
    read: scope => handle(scope),
    command: ({ command, ...scope }) => handle(scope, command),
  };
}
