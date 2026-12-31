import { createContext, useContext } from "react";
import { startedChats, type LifecycleProjection, type WorkflowRequest } from "@legioncode/sdk";
import { isCloudExploreRun, type HostedSession } from "@repo/platform-protocol";
import { z } from "zod";
import type { ChatInterfaceEntry } from "../chat-interface/chatEntries.js";
import { cloudChildren, type CloudHost } from "../hosted/cloudDispatch.js";

const empty: ReadonlyMap<string, HostedSession> = new Map();
export const CloudRoster = createContext(empty);
export const useCloudSessions = () => useContext(CloudRoster);

// A related repository is insufficient. The saved dispatch must name this
// exact source. A local source can target a different Cloud project.
function linkedSessions(host: CloudHost | null) {
  if (!host?.workspaceId) return [];
  const source = host.source;
  const parent = host.sessions.find(row => row.id === source.id && !row.archivedAt &&
    row.workspaceId === host.workspaceId && row.userId === host.owner);
  const counts = new Map<string, number>();
  for (const row of host.sessions) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  if (source.kind === "hosted" && (!parent || parent.dispatch || counts.get(source.id) !== 1)) return [];
  return cloudChildren(host).filter(row => row.id !== source.id && counts.get(row.id) === 1 &&
    (source.kind === "local" || (!!parent?.repository && row.repository === parent.repository)));
}

export function matchesLaunch(session: HostedSession, request: WorkflowRequest) {
  const { dispatch } = session;
  return !!dispatch && !!request.launch && dispatch.proposalId === request.requestId &&
    dispatch.turnId === request.launch.turnId && dispatch.attemptId === request.launch.runAttemptId &&
    (dispatch.source.kind !== "local" || dispatch.source.id === request.launch.threadId);
}

// startedChats validates the whole persisted answer. Only recover the slot
// and route it omits, never accept another ID from the raw answer.
const slot = z.object({
  assignment: z.number().int().positive(), route: z.enum(["build", "explore"]),
  status: z.literal("admitted"), sessionId: z.string().uuid(),
});

function matchesSlot(session: HostedSession, request: WorkflowRequest, index: number) {
  const dispatch = session.dispatch;
  if (!dispatch) return false;
  if (request.form?.chatExchange?.action === "start_child_chats") return dispatch.worker === 1;
  const answer = request.answers.find(row => row.questionId === "cloudDispatch")?.value;
  if (!answer) return false;
  const json = answer.split("\n")[1];
  if (!json) return dispatch.worker === index + 1 && !isCloudExploreRun(dispatch.runId);
  try {
    const rows: unknown = JSON.parse(json);
    if (!Array.isArray(rows)) return false;
    const parsed = slot.safeParse(rows[dispatch.worker - 1]);
    return parsed.success && parsed.data.assignment === dispatch.worker && parsed.data.sessionId === session.id &&
      (parsed.data.route === "explore") === isCloudExploreRun(dispatch.runId);
  } catch { return false; }
}

export function cloudRoster(host: CloudHost | null, entries: readonly ChatInterfaceEntry[],
  active: LifecycleProjection | null) {
  const candidates = new Map(linkedSessions(host).map(session => [session.id, session]));
  const admitted = new Map<string, HostedSession>();
  if (!host || !candidates.size) return empty;
  // Direct launches have no proposal answer. A reserved session alone is
  // insufficient until the host has an execution thread and run.
  for (const session of candidates.values()) {
    if (!session.dispatch?.proposalId && session.threadId && (session.activeRunId || session.latestRunId))
      admitted.set(session.id, session);
  }
  const projections = new Map<string, LifecycleProjection>();
  for (const { projection } of entries) {
    if (projection && projection.lastSequence > (projections.get(projection.turnId)?.lastSequence ?? -1))
      projections.set(projection.turnId, projection);
  }
  if (active) projections.set(active.turnId, active);
  const thread = host.source.kind === "local" ? host.source.id :
    host.sessions.find(row => row.id === host.source.id)?.threadId;
  for (const projection of projections.values()) {
    const attempt = projection.runtimeAttempt;
    if (!attempt || attempt.threadId !== thread) continue;
    for (const { request } of projection.items) {
      const launch = request?.launch;
      if (!request || !launch || launch.turnId !== projection.turnId || launch.threadId !== thread ||
          launch.runAttemptId !== attempt.runAttemptId) continue;
      startedChats(request).forEach(({ id, local }, index) => {
        const session = candidates.get(id);
        if (!local && session && matchesLaunch(session, request) && matchesSlot(session, request, index))
          admitted.set(id, session);
      });
    }
  }
  return admitted.size ? admitted : empty;
}
