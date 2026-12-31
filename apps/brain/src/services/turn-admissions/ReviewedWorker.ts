import { CloudDispatchSchema, runIdFromTurnId, turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
import type { AdmitTurnWithPromptInput } from "@repo/persistence";
import { fetchRunRuntimeRoute } from "../../controllers/chat-runtime-helpers";
import { DomainError } from "../../domain/errors";
import type { Env } from "../../types/ai";
import { withTranscriptRepository } from "../sessions/TranscriptPersistenceFactory";
import { withTurnAdmissionRepository } from "./TurnAdmissionPersistenceFactory";

type Dispatch = NonNullable<HostedSession["dispatch"]>;
type Child = { userId: string; sessionId: string; workspaceId: string };

function conflict(): never {
  throw new DomainError("CLOUD_REVIEW_CONFLICT", "The reviewed Cloud assignment is unavailable.", 409);
}

async function lookup(env: Env, userId: string, id: string) {
  return withTranscriptRepository(env, async store =>
    (await store.listSessions(userId, id)).sessions.find(row => row.id === id && row.userId === userId && !row.archivedAt));
}

export async function admittedWorker(env: Env, child: Child, dispatch: Dispatch) {
  const row = await withTurnAdmissionRepository(env, store =>
    store.getBySessionAndRunId(child.sessionId, dispatch.runId));
  return row?.state === "admitted" && row.userId === child.userId && row.workspaceId === child.workspaceId &&
    row.sessionId === child.sessionId && row.runId === dispatch.runId && row.clientMessageId === dispatch.requestId &&
    row.turnId === turnIdFromRunId(dispatch.runId, dispatch.requestId) && !row.revisionOfTurnId && !row.continuationOfTurnId;
}

// Only an independently admitted original turn frees a worker from its parent.
// A saved session, a created run and a reserved scope are all insufficient.
export async function initialReview(env: Env, child: Child, runId: string, requestId: string, revision?: string) {
  const session = await lookup(env, child.userId, child.sessionId);
  if (!session || session.workspaceId !== child.workspaceId) return conflict();
  if (!session.dispatch?.review) return;
  const dispatch = CloudDispatchSchema.parse(session.dispatch);
  if (dispatch.owner !== child.userId) return conflict();
  if (await admittedWorker(env, child, dispatch)) return;
  if (dispatch.runId !== runId || dispatch.requestId !== requestId || revision) return conflict();
  if (dispatch.source.kind === "local") return;
  const parent = await lookup(env, child.userId, dispatch.source.id);
  if (!parent || parent.dispatch || parent.workspaceId !== child.workspaceId ||
      parent.repository !== session.repository || parent.id === child.sessionId) return conflict();
  return dispatch;
}

export async function checkParent(env: Env, sessionId: string, workspaceId: string, dispatch: Dispatch,
  admission?: AdmitTurnWithPromptInput) {
  const response = await fetchRunRuntimeRoute(env, runIdFromTurnId(dispatch.turnId), "execution-engine-v1", {
    method: "POST", path: "/lifecycle-user-input", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verifyDispatch: dispatch, sessionId, workspaceId, admission }),
  });
  if (!response.ok) return conflict();
  const result: unknown = await response.json();
  if (!admission && result === true) return;
  if (admission && typeof result === "string" && result) return result;
  return conflict();
}
