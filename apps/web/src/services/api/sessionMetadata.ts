import { type HostedSession, type HostedSessionPullRequestsResponse, type HostedSessionReadReceipt, type HostedSessionWorkspaceContext } from "@legioncode/sdk";
import type { AgentSession, SessionStatus } from "../../types/session";
import { isCanonicalRunId } from "../../lib/run-id";
import { normalizeSessionRunMode } from "../sessionRunMode";
import { createHostedAppServerClient } from "./appServerClient";

export type { HostedSessionWorkspaceContext } from "@legioncode/sdk";

// Retain the lifetime and response-body contract of the replaced hosted fetches.
function client() {
  return createHostedAppServerClient({ timeoutMs: null, maxResponseBytes: null });
}

export async function hydrateSessionsFromServer(accountId?: string): Promise<Record<string, AgentSession>> {
  const sessions = await client().listSessions({ includeActivity: true });
  if (accountId && sessions.some((session) => session.userId !== accountId)) {
    throw new Error("The session list belongs to another account.");
  }
  return Object.fromEntries(sessions.map(mapServerSession)
    .filter((session): session is AgentSession => session !== null)
    .map((session) => [session.id, session]));
}

export async function persistSession(session: AgentSession): Promise<AgentSession> {
  return mapped(await client().createSession({
    sessionId: session.id, title: session.name, mode: session.mode,
    ...(session.activeRunId !== null ? { runId: session.activeRunId } : {}),
    ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
    ...(session.repository !== null ? { repository: session.repository } : {}),
  }));
}

export async function renameSessionTitle(sessionId: string, title: string): Promise<AgentSession> {
  return mapped(await client().renameSession(sessionId, title));
}
export async function pinSession(sessionId: string): Promise<AgentSession> {
  return mapped(await client().pinSession(sessionId));
}
export async function unpinSession(sessionId: string): Promise<AgentSession> {
  return mapped(await client().unpinSession(sessionId));
}
export async function archiveSession(sessionId: string): Promise<AgentSession> {
  return mapped(await client().archiveSession(sessionId));
}
export async function unarchiveSession(sessionId: string): Promise<AgentSession> {
  return mapped(await client().unarchiveSession(sessionId));
}
export async function deleteArchivedSession(sessionId: string): Promise<void> {
  await client().deleteArchivedSession(sessionId);
}
export async function hydrateArchivedSessionsFromServer(): Promise<AgentSession[]> {
  return (await client().listArchivedSessions()).map(mapServerSession)
    .filter((session): session is AgentSession => session !== null);
}

export async function setSessionActivityReview(
  sessionId: string,
  terminalTurnId: string,
  settled: boolean,
) {
  return await client().setSessionActivityReview(sessionId, terminalTurnId, settled);
}

export async function acknowledgeSessionReadReceipt(
  sessionId: string,
  terminalTurnId: string,
): Promise<HostedSessionReadReceipt> {
  return await client().acknowledgeSessionReadReceipt(sessionId, terminalTurnId);
}

export async function getSessionWorkspaceContext(
  sessionId: string,
  runId?: string,
  signal?: AbortSignal,
): Promise<HostedSessionWorkspaceContext> {
  return await createHostedAppServerClient({
    signal,
    timeoutMs: null,
    maxResponseBytes: null,
  }).getSessionWorkspaceContext(sessionId, runId);
}

export async function getSessionPullRequests(
  sessionId: string,
  signal?: AbortSignal,
): Promise<HostedSessionPullRequestsResponse> {
  return await createHostedAppServerClient({
    signal,
    timeoutMs: null,
    maxResponseBytes: null,
  }).getSessionPullRequests(sessionId);
}

function mapped(session: ServerSessionRecord): AgentSession {
  const result = mapServerSession(session);
  if (!result) throw new Error("Invalid session response");
  return result;
}

export type ServerSessionRecord = HostedSession;

export function mapServerSession(session: ServerSessionRecord): AgentSession | null {
  // An idle, unbound draft can have a preallocated run but no turn to restore.
  const unboundDraft = session.status === "idle" && session.repository === null &&
    session.workspaceId === null && session.threadId === null &&
    !session.latestRunId && !session.lastTerminalTurnId;
  const activeRunId = !unboundDraft && isCanonicalRunId(session.activeRunId)
    ? session.activeRunId
    : null;

  const latestRunId = isCanonicalRunId(session.latestRunId) ? session.latestRunId : activeRunId;

  return {
    id: session.id,
    hostedWorker: session,
    ...(session.dispatch ? { dispatch: session.dispatch } : {}),
    workspaceId: session.workspaceId,
    threadId: session.threadId,
    name: session.title,
    titleSource: session.titleSource ?? "preview",
    ...mapServerThreadMetadata(session),
    persistenceStatus: "saved",
    repository: session.repository,
    activeRunId,
    latestRunId,
    runIds: Array.from(new Set([activeRunId, latestRunId].filter((id): id is string => id !== null))),
    status: mapServerStatus(session.status),
    mode: normalizeSessionRunMode(session.mode),
    pinnedAt: session.pinnedAt ?? null,
    archivedAt: session.archivedAt ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

function mapServerStatus(status: ServerSessionRecord["status"]): SessionStatus {
  return status;
}

function mapServerThreadMetadata(
  session: ServerSessionRecord,
): Pick<
  AgentSession,
  | "titleVersion"
  | "titleStatus"
  | "lastTerminalTurnId"
  | "writer"
  | "lastTerminalTurn"
  | "waitingForInputTurnId"
  | "activityContext"
  | "activityReview"
  | "lastAcknowledgedTerminalTurnId"
> {
  return {
    ...(isTitleVersion(session.titleVersion)
      ? { titleVersion: session.titleVersion }
      : {}),
    ...(isTitleStatus(session.titleStatus)
      ? { titleStatus: session.titleStatus }
      : {}),
    lastTerminalTurnId: session.lastTerminalTurnId ?? null,
    ...(session.writer ? { writer: session.writer } : {}),
    ...(session.lastTerminalTurn !== undefined ? { lastTerminalTurn: session.lastTerminalTurn } : {}),
    ...(session.waitingForInputTurnId !== undefined ? { waitingForInputTurnId: session.waitingForInputTurnId } : {}),
    ...(session.activityContext ? { activityContext: session.activityContext } : {}),
    ...(session.activityReview !== undefined ? { activityReview: session.activityReview } : {}),
    lastAcknowledgedTerminalTurnId:
      session.lastAcknowledgedTerminalTurnId ?? null,
  };
}

function isTitleVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isTitleStatus(
  value: unknown,
): value is NonNullable<AgentSession["titleStatus"]> {
  return value === "pending" || value === "ready" || value === "failed";
}
