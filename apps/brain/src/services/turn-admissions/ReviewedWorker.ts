import { CloudDispatchSchema, runIdFromTurnId, turnIdFromRunId, type HostedSession, type PrivateReviewResult } from "@repo/platform-protocol";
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

export async function admittedWorker(env: Env, child: Child, dispatch: Dispatch, threadId?: string) {
  const row = await withTurnAdmissionRepository(env, store =>
    store.getByTurnId(turnIdFromRunId(dispatch.runId, dispatch.requestId)));
  return row?.state === "admitted" && row.userId === child.userId && (!threadId || row.threadId === threadId) && row.workspaceId === child.workspaceId &&
    row.sessionId === child.sessionId && row.runId === dispatch.runId && row.clientMessageId === dispatch.requestId &&
    row.turnId === turnIdFromRunId(dispatch.runId, dispatch.requestId) && !row.revisionOfTurnId && !row.continuationOfTurnId;
}

// Only an independently admitted original turn frees a worker from its parent.
// A saved session, a created run and a reserved scope are all insufficient.
export async function initialReview(env: Env, child: Child, runId: string, requestId: string, revision?: string) {
  const session = await lookup(env, child.userId, child.sessionId);
  if (!session) return conflict();
  if (!session.dispatch?.review) return;
  if (session.workspaceId !== child.workspaceId) return conflict();
  const dispatch = CloudDispatchSchema.parse(session.dispatch);
  if (dispatch.owner !== child.userId) return conflict();
  if (await admittedWorker(env, child, dispatch)) return;
  if (dispatch.runId !== runId || dispatch.requestId !== requestId || revision) return conflict();
  if (dispatch.source.kind === "local") return dispatch;
  const parent = await lookup(env, child.userId, dispatch.source.id);
  if (!parent || parent.dispatch || parent.workspaceId !== child.workspaceId ||
      parent.repository !== session.repository || parent.id === child.sessionId) return conflict();
  return dispatch;
}

export async function checkParent(env: Env, sessionId: string, workspaceId: string, dispatch: Dispatch,
  admission?: AdmitTurnWithPromptInput) {
  const gate = dispatch.source.kind === "local" ? dispatch.runId : runIdFromTurnId(dispatch.turnId);
  const response = await fetchRunRuntimeRoute(env, gate, "execution-engine-v1", {
    method: "POST", path: "/lifecycle-user-input", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verifyDispatch: dispatch, sessionId, workspaceId, admission }),
  });
  if (!response.ok) return conflict();
  const result: unknown = await response.json();
  if (!admission && result === true) return;
  if (admission && typeof result === "string" && result) return result;
  return conflict();
}

// A turn reservation or a client-reported session ID cannot prove admission.
export async function withAdmissionEvidence(env: Env, result: PrivateReviewResult) {
  const decision = result.decision;
  const target = decision?.target;
  if (!decision || !target) return result;
  const admitted: string[] = [];
  for (const slot of decision.slots) {
    if (!("dispatch" in slot)) continue;
    const child = { sessionId: slot.sessionId, userId: target.owner, workspaceId: target.workspaceId };
    try {
      const session = await lookup(env, target.owner, slot.sessionId);
      if (session?.workspaceId === target.workspaceId && session.threadId && session.dispatch &&
          JSON.stringify(CloudDispatchSchema.parse(session.dispatch)) === JSON.stringify(slot.dispatch) &&
          await admittedWorker(env, child, slot.dispatch, session.threadId)) admitted.push(slot.sessionId);
    } catch {
      // A partial receipt would permanently exclude unreadable workers on replay.
      throw new DomainError("CLOUD_ADMISSION_UNAVAILABLE", "Cloud admission evidence is unavailable.", 502, true);
    }
  }
  return { ...result, admitted };
}
