import type { NativeProviderBindingScope, SessionRecord, TurnAdmissionRecord } from "@repo/persistence";
import {
  createRunAttemptId, createThreadId, HostedSessionCreateRequestSchema, RunIdSchema, turnIdFromRunId,
} from "@repo/platform-protocol";
import { startRunTurn } from "../../controllers/chat-runtime-helpers";
import { createPersistedSession } from "../../integration/app-server/HostedSessionCreation";
import { admissionIdentity } from "../../integration/app-server/HostedTurnScope";
import { hasUserCloudAccess } from "../../services/AuthService";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withSessionReadReceiptRepository } from "../../services/sessions/SessionReadReceiptPersistenceFactory";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { withWorkspaceRepository } from "../../services/workspaces/WorkspacePersistenceFactory";
import type { Env } from "../../types/ai";
import { savedReviewReadiness } from "./HostedSavedReview";
import type { WriterDispatch, writerTarget } from "./HostedWriterTarget";

export class UnconfirmedWriter extends Error {
  constructor() {
    super("Writer submission is unconfirmed. Check the child session before launching again.");
  }
}

export function writerIdentity(sessionId: string) {
  const runId = RunIdSchema.parse("run_" + sessionId.replaceAll("-", ""));
  const clientMessageId = "writer_" + sessionId;
  return { runId, clientMessageId, turnId: turnIdFromRunId(runId, clientMessageId) };
}

export function writerSession(env: Env, request: Request, parent: NativeProviderBindingScope,
  input: WriterDispatch, route: ReturnType<typeof writerTarget>) {
  const { workspaceId, userId } = parent;
  const { childSessionId: sessionId, repository, branch, environmentId } = input;
  const { runId, clientMessageId, turnId } = writerIdentity(sessionId);
  const { signal } = request;
  if (runId === parent.runId || sessionId === parent.sessionId.toLowerCase()) throw new Error("Invalid child");

  function checkChild(child: SessionRecord | undefined, threadId: string | null) {
    if (!child || child.id !== sessionId || child.userId !== userId || child.workspaceId !== workspaceId ||
        child.repository !== repository || child.taskId !== sessionId || child.threadId !== threadId ||
        child.archivedAt || child.mode !== "build" || child.status !== "idle" || child.activeRunId ||
        child.latestRunId || !route.matches(child.writer)) throw new UnconfirmedWriter();
  }

  async function authorize(threadId?: string) {
    signal.throwIfAborted();
    if (env.APP_SERVER_ENVIRONMENT_ID !== environmentId || !await hasUserCloudAccess(request, env, userId) ||
        await savedReviewReadiness(env, parent, environmentId) !== "ready") throw new Error("Parent unavailable");
    const projects = await withWorkspaceRepository(env, repo => repo.listWorkspaces(userId, workspaceId));
    const project = projects.filter(item => item.workspace.id === workspaceId);
    const entry = project[0];
    if (!entry || project.length !== 1 || entry.workspace.userId !== userId || entry.workspace.status !== "active" ||
        !entry.repository.id || entry.repository.id !== entry.workspace.repoId ||
        entry.repository.fullName !== repository || repository !== entry.repository.owner + "/" + entry.repository.name ||
        (entry.workspace.lastSelectedBranch || entry.workspace.defaultBranch || entry.repository.defaultBranch) !== branch)
      throw new Error("Project changed");

    // The session transaction serializes siblings, caps writers (including
    // archived ones) and rejects existing task IDs. Never scan the sidebar.
    const { lead, child } = await withTranscriptRepository(env, async repo => {
      if (!threadId && await repo.findSessionScope(userId, { sessionId, includeArchived: true }))
        throw new UnconfirmedWriter();
      const lead = (await repo.listSessions(userId, parent.sessionId)).sessions.find(row => row.id === parent.sessionId);
      const child = threadId ? (await repo.listSessions(userId, sessionId)).sessions.find(row => row.id === sessionId) : undefined;
      return { lead, child };
    });
    if (!lead || lead.writer || lead.archivedAt || lead.userId !== userId || lead.workspaceId !== workspaceId ||
        lead.threadId !== parent.threadId || lead.repository !== repository ||
        lead.activeRunId !== parent.runId || lead.latestRunId !== parent.runId) throw new Error("Parent changed");
    const run = await withRunRepository(env, repo => repo.getRun(parent.runId, userId));
    if (!run || run.id !== parent.runId || run.sessionId !== lead.id || run.taskId !== lead.taskId ||
        run.userId !== userId || run.workspaceId !== workspaceId || run.branch !== branch) throw new Error("Run changed");

    if (threadId) {
      checkChild(child, threadId);
      const states = await withSessionReadReceiptRepository(env, repo =>
        repo.listReadStates(userId, [sessionId], { includeActivity: true }));
      if (states.some(state => state.lastTerminalTurnId || state.lastTerminalTurn)) throw new UnconfirmedWriter();
    }
    signal.throwIfAborted();
    return { repository: entry.repository, taskId: lead.taskId };
  }

  async function reserve(correlationId: string) {
    const scope = { userId, workspaceId, sessionId, runId, clientMessageId };
    const threadId = createThreadId();
    const runAttemptId = createRunAttemptId();
    function checkReservation(row: TurnAdmissionRecord | null) {
      // reserve is idempotent. Only the caller whose fresh attempt was stored may submit.
      if (!row || row.state !== "reserved" || row.executionState !== "pending" ||
          row.userId !== userId || row.workspaceId !== workspaceId || row.sessionId !== sessionId ||
          row.runId !== runId || row.clientMessageId !== clientMessageId || row.threadId !== threadId ||
          row.turnId !== turnId || row.runAttemptId !== runAttemptId || row.revisionOfTurnId ||
          row.continuationOfTurnId || row.originalPromptId) throw new UnconfirmedWriter();
      return admissionIdentity(workspaceId, row);
    }
    if (await withTurnAdmissionRepository(env, repo => repo.getByTurnId(turnId))) throw new UnconfirmedWriter();
    signal.throwIfAborted();
    const child = await createPersistedSession(HostedSessionCreateRequestSchema.parse({
      sessionId, workspaceId, repository, mode: "build", writer: route.writer,
      title: "Build " + sessionId.slice(0, 6) + " · " + route.writer.label,
    }), userId, env);
    checkChild(child, null);
    signal.throwIfAborted();
    const identity = checkReservation(await withTurnAdmissionRepository(env, repo =>
      repo.reserve({ ...scope, threadId, turnId, runAttemptId })));
    signal.throwIfAborted();
    const started = await startRunTurn(env, runId, { sessionId, userId, workspaceId, clientMessageId,
      correlationId, admittedIdentity: identity }, "execution-engine-v1");
    if (JSON.stringify(identity) !== JSON.stringify(started)) throw new UnconfirmedWriter();
    signal.throwIfAborted();
    return { identity, async confirm() {
      checkReservation(await withTurnAdmissionRepository(env, repo => repo.getByTurnId(turnId)));
    } };
  }
  return { authorize, reserve, runId, clientMessageId, sessionId };
}
