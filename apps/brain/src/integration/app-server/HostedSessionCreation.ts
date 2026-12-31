import { pinCloudDestination } from "../../services/workspaces/CloudDestination";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { CloudDispatchSchema, type HostedSessionCreateRequest } from "@repo/platform-protocol";
import type { SessionRecord } from "@repo/persistence";
import type { Env } from "../../types/ai";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";

export async function createPersistedSession(
  body: HostedSessionCreateRequest,
  userId: string,
  env: Env,
): Promise<SessionRecord> {
  if (body.destination || body.dispatch) await pinCloudDestination(env, userId, body);
  if (body.dispatch?.review) await reserveReview(body, userId, env);
  const session = await ensureTranscriptSession(body, userId, env, null);
  if (!body.runId) {
    return session;
  }

  await ensureSessionRun(body, body.runId, userId, env);
  return await ensureTranscriptSession(body, userId, env, body.runId);
}

// The SQL uniqueness constraint protects one worker. Bind the entire choice
// before creating any sibling so concurrent tabs cannot launch disjoint slots.
async function reserveReview(body: HostedSessionCreateRequest, userId: string, env: Env) {
  const dispatch = CloudDispatchSchema.parse(body.dispatch);
  const { source, turnId, attemptId, proposalId, review, worker } = dispatch;
  const slot = review?.[worker - 1];
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket || !slot || !("sessionId" in slot) || slot.sessionId !== body.sessionId ||
      dispatch.owner !== userId || !body.workspaceId)
    throw new AppServerOperationError(409, "conflict", "Cloud review does not match this session.");

  const identity = JSON.stringify([source.kind, source.id, turnId, attemptId, proposalId]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const key = "cloud-environments/" + encodeURIComponent(userId) + "/reviews/" + id;
  const value = JSON.stringify([body.workspaceId, review]);
  const written = await bucket.put(key, value, { onlyIf: { etagDoesNotMatch: "*" } });
  if (!written && await (await bucket.get(key))?.text() !== value)
    throw new AppServerOperationError(409, "conflict", "This proposal already has a different review.");
}

async function ensureTranscriptSession(
  body: HostedSessionCreateRequest,
  userId: string,
  env: Env,
  activeRunId: string | null,
): Promise<SessionRecord> {
  return await withTranscriptRepository(env, (repository) =>
    repository.ensureSession({
      ...(body.dispatch ? { dispatch: CloudDispatchSchema.parse(body.dispatch) } : {}),
      sessionId: body.sessionId,
      userId,
      workspaceId: body.workspaceId ?? null,
      title: body.title ?? "Untitled task",
      titleSource: "preview",
      repository: body.repository ?? null,
      activeRunId,
      mode: body.mode ?? "build",
      status: "idle",
    }),
  );
}

async function ensureSessionRun(
  body: HostedSessionCreateRequest,
  runId: string,
  userId: string,
  env: Env,
): Promise<void> {
  await withRunRepository(env, async (repository) => {
    await repository.ensureRun({
      id: runId,
      userId,
      workspaceId: body.workspaceId ?? null,
      sessionId: body.sessionId,
      taskId: body.sessionId,
      status: "created",
      mode: body.mode ?? "build",
    });
  });
}
