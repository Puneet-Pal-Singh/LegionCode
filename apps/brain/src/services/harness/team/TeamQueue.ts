import { AppServerOperationError } from "@legioncode/app-server/server";
import { createLogger } from "@repo/observability";
import { containsTeamCredential, HarnessTeamScopeSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { Env } from "../../../types/ai";
import { hasUserCloudAccess } from "../../AuthService";
import { withTranscriptRepository } from "../../sessions/TranscriptPersistenceFactory";
import { createPostgresHostedHarnessControlPlane } from "../PostgresHostedHarnessControlPlane";
import { executeTeamPhase } from "./TeamExecution";
import { deliverTeamResult } from "./TeamDelivery";
import { advanceLeadReturn } from "./TeamLeadReturn";
import { canRunDelegation, readTeamReviewSource } from "./TeamReviewSource";
import { active, delegationSchema, type Entry, openTeamStore, stopTeam, teamReceipt, type TeamStore, unavailable } from "./TeamStore";

export const addressSchema = z.object({
  userId: z.string().min(1),
  scope: HarnessTeamScopeSchema,
}).strict();
type Address = z.infer<typeof addressSchema>;

async function verifyOwnership(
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
  signal.throwIfAborted();
  return { plane, context };
}

function teamStore(env: Env, { userId, scope }: Address) {
  if (!env.EDIT_ARTIFACTS)
    throw new AppServerOperationError(503, "server_unavailable", "Team storage unavailable.", undefined, false);
  return openTeamStore(env.EDIT_ARTIFACTS, userId, scope);
}

export async function authorizeTeam(
  env: Env, address: Address, signal: AbortSignal, expectedEnvironmentId: string | null,
) {
  const { plane, context } = await verifyOwnership(env, address, signal, expectedEnvironmentId);
  const store = await teamStore(env, address);
  signal.throwIfAborted();
  return { plane, context, store };
}

async function authorizeWake(env: Env, address: Address, signal: AbortSignal) {
  try {
    // Alarms have no browser origin and must never get the localhost exemption.
    const request = new Request("https://team.internal/alarm");
    if (await hasUserCloudAccess(request, env, address.userId) !== true) return null;
    return await verifyOwnership(env, address, signal);
  } catch {
    // Never persist identity or placement diagnostics in shared history.
    return null;
  }
}

function denyDispatch(entry: Entry) {
  const error = "Could not verify cloud access to this conversation. Start a new run after restoring access.";
  if (entry.run.sourceStatus === "waiting") return unavailable(entry, error);
  for (const child of entry.run.children) {
    if (!active(child)) continue;
    child.state = child.state === "running" ? "interrupted" : "failed";
    child.error = error;
  }
}

function reviewSource(env: Env, address: Address, entry: Entry) {
  const { sourceTurnId: turnId, prompt } = entry.run;
  if (!turnId || !entry.sourceAttempt) return Promise.resolve({
    status: "unavailable" as const, error: "Missing original turn identity.",
  });
  return readTeamReviewSource(env, address.userId, address.scope,
    { turnId, ...entry.sourceAttempt }, { prompt, context: entry.context });
}

// Settlement and transcript append live in different stores. The execution
// alarm stays armed until the transcript acknowledges the same generation.
// A lost reply can repeat delivery, never the model calls.
async function finishDelivery(
  env: Env, address: Address, store: TeamStore, entry: Entry, owner: string,
): Promise<number | null> {
  if (!entry.delivery || entry.delivery.state !== "pending") return null;
  const { sourceAttempt, run } = entry;
  if (!sourceAttempt || !run.sourceTurnId || entry.lease || run.children.some(active))
    throw new Error("Invalid review delivery state.");
  const origin = delegationSchema.parse({ ...sourceAttempt, turnId: run.sourceTurnId });
  const stopped = await store.parentStopped(origin);
  let state: "suppressed" | "delivered" = "suppressed";
  if (!stopped && run.sourceStatus === "ready" && run.children.some(child => child.state !== "stopped")) {
    if (!await authorizeWake(env, address, AbortSignal.timeout(10_000))) return 30_000;
    const latest = (await store.update()).find(item => item.delivery?.owner === owner);
    if (latest?.delivery?.state !== "pending" || latest.job || await store.parentStopped(origin)) return 0;
    // Retry approval covers the requested reviewers only. It never buys
    // a second response from the original builder.
    const lead = latest.attempts.length ? undefined : latest.leadReturn;
    if (lead?.state === "waiting" || lead?.state === "dispatched") {
      return advanceLeadReturn(env, address, store, owner, latest, async () => {
        const source = await reviewSource(env, address, latest);
        if (source.status !== "ready" || source.context !== latest.preparedContext ||
            !await authorizeWake(env, address, AbortSignal.timeout(10_000)) ||
            await store.parentStopped(origin)) return false;
        return (await store.update()).some(item => item.delivery?.owner === owner &&
          item.delivery.state === "pending" && item.leadReturn?.state === "dispatched");
      });
    }
    await deliverTeamResult(env, address, teamReceipt(latest), lead);
    state = "delivered";
  }
  await store.update(entries => {
    const current = entries.find(item => item.delivery?.owner === owner);
    if (current?.delivery?.state === "pending" && !current.job) current.delivery.state = state;
  });
  createLogger({ service: "brain" }).info("hosted_review.settled", {
    state, elapsedMs: Date.now() - Date.parse(run.createdAt),
    completed: run.children.filter(child => child.state === "completed").length,
    interrupted: run.children.filter(child => child.state === "interrupted").length,
    children: run.children.length, generation: entry.attempts.length,
  });
  return null;
}

// Return the next wake delay, or null once this admission has settled.
export async function advanceTeam(env: Env, address: Address, jobId: string): Promise<number | null> {
  const signal = AbortSignal.timeout(660_000);
  const store = await teamStore(env, address);
  const entries = await store.update();
  const entry = entries.find(item => item.job?.id === jobId || item.delivery?.owner === jobId);
  if (!entry) return null;
  if (!entry.job) return finishDelivery(env, address, store, entry, jobId);
  if (entry.lease) return Math.max(1000, entry.lease.expires - Date.now());
  const authorization = await authorizeWake(env, address, signal);
  if (!authorization) {
    // Only settle the alarm's own admission. A later retry has a different job ID.
    await store.update(items => {
      const current = items.find(item => item.job?.id === jobId);
      if (current && !current.lease) denyDispatch(current);
    });
    return 0;
  }
  const { plane, context } = authorization;
  const parent = entry.delegation ?? (entry.run.sourceTurnId && entry.sourceAttempt
    ? delegationSchema.parse({ turnId: entry.run.sourceTurnId, ...entry.sourceAttempt }) : undefined);
  const cancelled = async () => (parent && await store.parentStopped(parent)) ||
    (entry.delegation && !await canRunDelegation(env, address.userId, address.scope, entry.delegation));
  if (await cancelled()) {
    await store.update(items => {
      const current = items.find(item => item.job?.id === jobId);
      if (current) stopTeam(items, { type: "stop", runId: current.run.id });
    });
    return 0;
  }
  if (entry.run.sourceStatus === "waiting") {
    const source = await reviewSource(env, address, entry);
    if (source.status === "waiting") return 5000;
    await store.update(items => {
      const current = items.find(item => item.job?.id === jobId);
      if (current?.run.sourceStatus !== "waiting") return;
      if (source.status === "stopped") return stopTeam(items, { type: "stop", runId: current.run.id });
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
  if (claimed) {
    // Recheck after model lookup, including on retry and synthesis. Share
    // only concurrent reads of the same evidence, never a previous verdict.
    let verifying: ReturnType<typeof reviewSource> | undefined;
    const reauthorize = async (operation: "models" | "generate", childId: string, childSignal: AbortSignal) => {
      const reject = (change: (entry: Entry) => void) => store.owned(owner, current => {
        if (!childSignal.aborted && current.run.children.some(child => child.id === childId && child.state === "running"))
          change(current);
      });
      const checkAccess = async () => {
        childSignal.throwIfAborted();
        if (await authorizeWake(env, address, childSignal)) return !childSignal.aborted;
        await reject(denyDispatch);
        return false;
      };
      if (!await checkAccess()) return false;
      if (await cancelled()) {
        await reject(current => stopTeam([current], { type: "stop", runId: current.run.id }));
        return false;
      }
      if (operation !== "generate" || !claimed.run.sourceTurnId) return true;
      verifying ??= reviewSource(env, address, claimed).finally(() => { verifying = undefined; });
      const source = await verifying;
      if (source.status === "stopped") {
        await reject(current => stopTeam([current], { type: "stop", runId: current.run.id }));
        return false;
      }
      // Replay can span multiple pages and artifact reads. Its initial
      // authorization cannot authorize a later call after access is revoked.
      if (source.status === "ready" && source.context === claimed.preparedContext) return checkAccess();
      await reject(current => unavailable(current,
        "The saved turn changed or could not be verified again. Start a new review."));
      return false;
    };
    await executeTeamPhase(claimed, store, owner, plane, context, reauthorize);
  }
  return 0;
}
