import { pinCloudDestination } from "../../services/workspaces/CloudDestination";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { fetchRunRuntimeRoute } from "../../controllers/chat-runtime-helpers";
import { runIdFromTurnId, CloudDispatchSchema, type HostedSessionCreateRequest } from "@repo/platform-protocol";
import type { SessionRecord } from "@repo/persistence";
import type { Env } from "../../types/ai";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";

export async function createPersistedSession(
  body: HostedSessionCreateRequest,
  userId: string,
  env: Env,
): Promise<SessionRecord> {
  const { dispatch } = body;
  if (dispatch?.review && dispatch.source.kind === "hosted") {
    const response = await fetchRunRuntimeRoute(env, runIdFromTurnId(dispatch.turnId), "execution-engine-v1", {
      method: "POST", path: "/lifecycle-user-input", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verifyDispatch: dispatch, sessionId: body.sessionId, workspaceId: body.workspaceId }),
    });
    if (!response.ok || await response.json() !== true)
      throw new AppServerOperationError(409, "conflict", "The parent review is no longer active.");
  }
  // Preflight first, then claim the unique SQL slot before writing its pin.
  // A failed pin leaves a recoverable idle row, never a runnable worker.
  let reserved: SessionRecord | undefined;
  if (body.destination || dispatch) await pinCloudDestination(env, userId, body, false, async () => {
    if (dispatch?.review) reserved = await ensureTranscriptSession(body, userId, env, null);
  });
  const session = reserved ?? await ensureTranscriptSession(body, userId, env, null);
  if (!body.runId) {
    return session;
  }

  await ensureSessionRun(body, body.runId, userId, env);
  return await ensureTranscriptSession(body, userId, env, body.runId);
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
