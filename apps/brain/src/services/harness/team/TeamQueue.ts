import { AppServerOperationError } from "@legioncode/app-server/server";
import { containsTeamCredential, HarnessTeamScopeSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { Env } from "../../../types/ai";
import { withTranscriptRepository } from "../../sessions/TranscriptPersistenceFactory";
import { createPostgresHostedHarnessControlPlane } from "../PostgresHostedHarnessControlPlane";
import { executeTeamPhase } from "./TeamExecution";
import { readTeamReviewSource } from "./TeamReviewSource";
import { openTeamStore, unavailable } from "./TeamStore";

export const addressSchema = z.object({
  userId: z.string().min(1),
  scope: HarnessTeamScopeSchema,
}).strict();
type Address = z.infer<typeof addressSchema>;

export async function authorizeTeam(
  env: Env, { userId, scope }: Address, signal: AbortSignal,
  expectedEnvironmentId = env.APP_SERVER_ENVIRONMENT_ID ?? null,
) {
  const { workspaceId, environmentId, sessionId } = scope;
  const context = { workspaceId, environmentId, userId, signal };
  const plane = createPostgresHostedHarnessControlPlane(env, expectedEnvironmentId);
  await plane.within(context, async () => undefined);
  const session = await withTranscriptRepository(env, repository =>
    repository.findSessionScope(userId, { sessionId }));
  if (!session || session.id !== sessionId || session.userId !== userId || session.workspaceId !== workspaceId)
    throw new AppServerOperationError(404, "not_found", "Conversation unavailable in this workspace.");
  if (!env.EDIT_ARTIFACTS)
    throw new AppServerOperationError(503, "server_unavailable", "Team storage unavailable.", undefined, false);
  const store = await openTeamStore(env.EDIT_ARTIFACTS, userId, scope);
  signal.throwIfAborted();
  return { plane, context, store };
}

// Return the next wake delay, or null once this admission has settled.
export async function advanceTeam(env: Env, address: Address, jobId: string): Promise<number | null> {
  const { store, plane, context } = await authorizeTeam(env, address, AbortSignal.timeout(660_000));
  const entry = (await store.update()).find(item => item.job?.id === jobId);
  if (!entry) return null;
  if (entry.lease) return Math.max(1000, entry.lease.expires - Date.now());
  if (entry.run.sourceStatus === "waiting") {
    const { sourceTurnId: turnId, prompt } = entry.run;
    const source = turnId && entry.sourceAttempt
      ? await readTeamReviewSource(env, address.userId, address.scope,
        { turnId, ...entry.sourceAttempt }, { prompt, context: entry.context })
      : { status: "unavailable" as const, error: "Missing original turn identity." };
    if (source.status === "waiting") return 5000;
    await store.update(items => {
      const current = items.find(item => item.job?.id === jobId);
      if (current?.run.sourceStatus !== "waiting") return;
      if (source.status === "unavailable") return unavailable(current, source.error);
      if (!source.context.trim() || source.context.length > 31_000 || containsTeamCredential(source.context))
        return unavailable(current, "Original turn cannot be shared safely. Start a new review.");
      current.preparedContext = source.context;
      current.run.sourceStatus = "ready";
    });
    return 0;
  }

  const owner = crypto.randomUUID();
  const claimed = await store.claim(jobId, owner);
  if (claimed) await executeTeamPhase(claimed, store, owner, plane, context);
  return 0;
}
