import { DomainError } from "../../domain/errors";
import { admittedWorker, checkParent } from "../../services/turn-admissions/ReviewedWorker";
import { AppServerOperationError, type AppServerComposition } from "@legioncode/app-server/server";
import { ReviewedHandoffResponse, SidebarPreferencesSchema } from "@legioncode/app-server/protocol";
import { withSharedPersistenceClient } from "../../services/sessions/TranscriptPersistenceFactory";
import { PostgresReviewedHandoffs, PostgresSidebarPreferences, SessionReadReceiptError, type SessionRecord } from "@repo/persistence";
import { CloudDispatchSchema, type HostedSessionWorkspaceContextRequest } from "@repo/platform-protocol";
import type { Env } from "../../types/ai";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { withSessionReadReceiptRepository } from "../../services/sessions/SessionReadReceiptPersistenceFactory";
import { withWorkspaceRepository } from "../../services/workspaces/WorkspacePersistenceFactory";
import { readPersistedThreadTitleScope, ThreadTitleService } from "../../services/thread-titles";
import { chatEnvironmentNames } from "../../services/workspaces/CloudEnvironments";
import { createPersistedSession } from "./HostedSessionCreation";

/** Bound only to a cookie-verified principal by the hosted controller. */
export function composeHostedSessionMetadata(
  env: Env,
  userId: string,
): NonNullable<AppServerComposition["sessionMetadataService"]> {
  const withReadState = async (session: SessionRecord | null): Promise<SessionRecord> => {
    const required = requireSession(session);
    return (await attachReadStates(env, userId, [required]))[0]!;
  };
  const mutate = async (operation: "pinSession" | "unpinSession" | "archiveSession" | "unarchiveSession", sessionId: string) => {
    const session = await withTranscriptRepository(env, (repository) => repository[operation](userId, sessionId));
    return { session: await withReadState(session) };
  };
  return {
    reviewedHandoffs: params => unavailableOnFailure(async () => {
      if (params.owner !== userId) throw new AppServerOperationError(403, "forbidden", "Account changed. Refresh the page.");
      const result = await withSharedPersistenceClient(env, client =>
        new PostgresReviewedHandoffs(client).apply(userId, params.workspaceId, params));
      switch (result.status) {
        case "missing": throw new AppServerOperationError(404, "not_found", "Workspace unavailable.");
        case "conflict": throw new AppServerOperationError(409, "conflict", "This copy already exists with different messages.");
        case "full": throw new AppServerOperationError(409, "conflict", "Delete a saved copy before sharing another.");
        case "ok": return ReviewedHandoffResponse.parse({ items: result.items });
      }
    }),
    sidebar: ({ owner, update }) => unavailableOnFailure(async () => {
      if (owner !== userId) throw new AppServerOperationError(403, "forbidden", "Account changed. Refresh the page.");
      return withSharedPersistenceClient(env, async client => {
        const store = new PostgresSidebarPreferences(client);
        if (update && await store.save(userId, update.revision, update.preferences)) {
          return { conflict: false, revision: update.revision + 1, preferences: update.preferences };
        }
        const saved = await store.read(userId);
        return { conflict: !!update, revision: saved?.revision ?? 0,
          preferences: saved ? SidebarPreferencesSchema.parse(saved.preferences) : { sections: [], placements: [] } };
      });
    }),
    list: (params) => unavailableOnFailure(async () => {
      const listed = await withTranscriptRepository(env, (repository) => repository.listSessions(userId));
      return { ...listed, sessions: await attachReadStates(env, userId, listed.sessions, params?.includeActivity, params?.includeActivityContext) };
    }),
    listArchived: () => unavailableOnFailure(async () => {
      const sessions = await withTranscriptRepository(env, (repository) => repository.listArchivedSessions(userId));
      return { sessions: await attachReadStates(env, userId, sessions) };
    }),
    workspaceContext: (params) => unavailableOnFailure(() => readWorkspaceContext(env, userId, params)),
    readReceipt: (params) => unavailableOnFailure(async () => {
      try {
        const receipt = await withSessionReadReceiptRepository(env, (repository) => repository.acknowledge({
          sessionId: params.sessionId,
          viewerId: userId,
          terminalTurnId: params.terminalTurnId,
          acknowledgedAt: new Date().toISOString(),
        }));
        return {
          sessionId: receipt.sessionId,
          lastAcknowledgedTerminalTurnId: receipt.lastAcknowledgedTerminalTurnId,
          acknowledgedAt: receipt.acknowledgedAt,
        };
      } catch (error) {
        if (error instanceof SessionReadReceiptError) {
          throw new AppServerOperationError(
            error.code === "session_not_found" ? 404 : 409,
            error.code === "session_not_found" ? "not_found" : "conflict",
            error.message,
          );
        }
        throw error;
      }
    }),
    setActivityReview: (params) => unavailableOnFailure(async () => {
      try {
        const activityReview = await withSessionReadReceiptRepository(env, (repository) => {
          if (!repository.setActivityReview) {
            throw new AppServerOperationError(503, "server_unavailable", "Activity review is unavailable");
          }
          return repository.setActivityReview({
            ...params,
            viewerId: userId,
            settledAt: new Date().toISOString(),
          });
        });
        return { sessionId: params.sessionId, activityReview };
      } catch (error) {
        if (error instanceof SessionReadReceiptError) {
          throw new AppServerOperationError(
            error.code === "session_not_found" ? 404 : 409,
            error.code === "session_not_found" ? "not_found" : "conflict",
            error.message,
          );
        }
        throw error;
      }
    }),
    create: (params) => unavailableOnFailure(async () => {
      if (params.workspaceId !== undefined) {
        const authorized = await withWorkspaceRepository(env, async (repository) =>
          (await repository.listWorkspaces(userId, params.workspaceId)).some(({ workspace }) => workspace.id === params.workspaceId && workspace.status === "active"),
        );
        if (!authorized) throw new AppServerOperationError(404, "not_found", "Workspace not found", "CLOUD_DESTINATION_WORKSPACE");
      }
      const dispatch = params.dispatch && CloudDispatchSchema.parse(params.dispatch);
      const lookup = (id: string) => withTranscriptRepository(env, async repository =>
        (await repository.listSessions(userId, id)).sessions.find(session => session.id === id));
      if (!dispatch && (await lookup(params.sessionId))?.dispatch) {
        throw new AppServerOperationError(409, "conflict", "Open the existing Cloud worker to continue.");
      }
      if (dispatch) {
        const slot = dispatch.review?.[dispatch.worker - 1];
        if ((dispatch.review && (!slot || !("sessionId" in slot) || slot.sessionId !== params.sessionId)) ||
            dispatch.owner !== userId || !params.workspaceId || !params.repository ||
            dispatch.runId !== params.runId || params.mode !== "build" ||
            JSON.stringify(dispatch.destination) !== JSON.stringify(params.destination)) {
          throw new AppServerOperationError(409, "conflict", "Review the Cloud account and destination again.");
        }
        const { source } = dispatch;
        // Local thread IDs are correlation data only. They grant no hosted or device access.
        if (source.kind === "hosted") {
          const parent = await lookup(source.id);
          if (!parent || parent.id === params.sessionId || parent.archivedAt || parent.dispatch ||
              parent.workspaceId !== params.workspaceId || parent.repository !== params.repository) {
            throw new AppServerOperationError(404, "not_found", "The source Cloud chat is unavailable.");
          }
        }
        const existing = await lookup(params.sessionId);
        if (existing) {
          if (existing.archivedAt || existing.workspaceId !== params.workspaceId || existing.repository !== params.repository ||
              JSON.stringify(existing.dispatch) !== JSON.stringify(dispatch)) {
            throw new AppServerOperationError(409, "conflict", "This Cloud request belongs to another task.");
          }
          // Only complete a partial creation. Never reset an admitted or settled child on retry.
          if (existing.activeRunId || existing.latestRunId || existing.status !== "idle") {
            if (dispatch.review && source.kind === "hosted" && !await admittedWorker(env,
              { userId, sessionId: params.sessionId, workspaceId: params.workspaceId }, dispatch))
              await checkParent(env, params.sessionId, params.workspaceId, dispatch);
            return { session: await withReadState(existing) };
          }
        }
      }
      return { session: await withReadState(await createPersistedSession(params, userId, env)) };
    }),
    rename: (params) => unavailableOnFailure(async () => {
      const titleScope = await readPersistedThreadTitleScope(env, userId, params.sessionId);
      if (!titleScope) throw new AppServerOperationError(409, "TITLE_SCOPE_UNAVAILABLE", "This task has no canonical title scope yet.");
      const session = await new ThreadTitleService(env).rename({
        sessionId: params.sessionId, ...titleScope, userId, title: params.title,
      });
      return { session: await withReadState(session) };
    }),
    pin: (sessionId) => unavailableOnFailure(() => mutate("pinSession", sessionId)),
    unpin: (sessionId) => unavailableOnFailure(() => mutate("unpinSession", sessionId)),
    archive: (sessionId) => unavailableOnFailure(() => mutate("archiveSession", sessionId)),
    unarchive: (sessionId) => unavailableOnFailure(() => mutate("unarchiveSession", sessionId)),
    deleteArchived: (sessionId) => unavailableOnFailure(async () => {
      const deleted = await withTranscriptRepository(env, (repository) => repository.deleteArchivedSession(userId, sessionId));
      if (!deleted) throw new AppServerOperationError(404, "not_found", "Archived session not found");
      return { deleted: true as const };
    }),
  };
}

async function readWorkspaceContext(
  env: Env,
  userId: string,
  params: HostedSessionWorkspaceContextRequest,
) {
  type ContextSession = Pick<SessionRecord, "id" | "userId" | "threadId" | "workspaceId" | "repository" | "activeRunId" | "latestRunId">;
  const session = await withTranscriptRepository<ContextSession | null>(env, async (repository) => {
    // A specific run already identifies the desired context. Only implicit
    // restores need to derive the latest admission from lifecycle history.
    if (params.runId) return repository.findSessionScope(userId, { sessionId: params.sessionId, includeArchived: true });
    const active = (await repository.listSessions(userId, params.sessionId)).sessions.find(
      (candidate) => candidate.id === params.sessionId,
    );
    if (active) return active;
    return (await repository.listArchivedSessions(userId, params.sessionId)).find(
      (candidate) => candidate.id === params.sessionId,
    ) ?? null;
  });
  if (!session || session.id !== params.sessionId || session.userId !== userId) {
    throw new AppServerOperationError(404, "not_found", "Session not found");
  }

  const runIds = params.runId
    ? [params.runId]
    : [...new Set([session.activeRunId, session.latestRunId].filter((id): id is string => Boolean(id)))];
  const run = !runIds.length ? null : await withRunRepository(env, async (repository) => {
    for (const runId of runIds) {
      const candidate = await repository.getRun(runId, userId);
      if (candidate) return candidate;
    }
    return null;
  });
  if (params.runId && !run) throw new AppServerOperationError(404, "not_found", "Session run not found");
  if (run && run.sessionId !== session.id) {
    throw new AppServerOperationError(404, "not_found", "Session run not found");
  }
  if (run?.workspaceId && session.workspaceId && run.workspaceId !== session.workspaceId) {
    throw new AppServerOperationError(404, "not_found", "Session workspace context not found");
  }

  const workspaceId = run?.workspaceId ?? session.workspaceId;
  // Only unbound legacy sessions need a repository-name search across workspaces.
  const workspaces = !workspaceId && !session.repository ? [] : await withWorkspaceRepository(env, (repository) =>
    repository.listWorkspaces(userId, workspaceId ?? undefined),
  );
  const boundWorkspace = workspaceId
    ? workspaces.find(({ workspace }) => workspace.id === workspaceId && workspace.userId === userId)
    : undefined;
  if (workspaceId && !boundWorkspace) {
    throw new AppServerOperationError(404, "not_found", "Session workspace context not found");
  }
  const legacyMatches = !workspaceId && session.repository
    ? workspaces.filter(({ repository }) => repository.fullName === session.repository)
    : [];
  const displayWorkspace = boundWorkspace ?? (legacyMatches.length === 1 ? legacyMatches[0] : undefined);
  const repository = displayWorkspace?.repository ?? null;
  const selectedBranch = (
    displayWorkspace?.workspace.lastSelectedBranch ||
    displayWorkspace?.workspace.defaultBranch ||
    displayWorkspace?.repository.defaultBranch ||
    null
  );

  return {
    sessionId: session.id,
    workspaceId,
    threadId: session.threadId,
    workspaceStatus: boundWorkspace?.workspace.status ?? null,
    repository,
    selectedBranch,
    runBranch: run?.branch?.trim() || null,
  };
}

async function attachReadStates(
  env: Env,
  userId: string,
  sessions: SessionRecord[],
  includeActivity = false,
  includeActivityContext = false,
): Promise<SessionRecord[]> {
  if (sessions.length === 0) return sessions;
  const ids = sessions.map(({ id }) => id);
  const [states, names] = await Promise.all([
    withSessionReadReceiptRepository(env, repository => repository.listReadStates(userId, ids, { includeActivity })),
    includeActivity && includeActivityContext ? chatEnvironmentNames(env, userId, ids) : undefined,
  ]);
  const bySession = new Map(states.map((state) => [state.sessionId, state]));
  return sessions.map(({ waitingForInputTurnId, activityContext, ...session }) => {
    const state = bySession.get(session.id);
    return {
      ...session,
      ...(names && (activityContext || names.has(session.id)) ? {
        activityContext: { ...activityContext, environmentName: names.get(session.id) },
      } : {}),
      lastTerminalTurnId: state?.lastTerminalTurnId ?? null,
      ...(includeActivity ? {
        waitingForInputTurnId: waitingForInputTurnId ?? null,
        lastTerminalTurn: state?.lastTerminalTurn ?? null,
        activityReview: state?.activityReview ?? null,
      } : {}),
      lastAcknowledgedTerminalTurnId: state?.lastAcknowledgedTerminalTurnId ?? null,
    };
  });
}

function requireSession(session: SessionRecord | null): SessionRecord {
  if (!session) throw new AppServerOperationError(404, "not_found", "Session not found");
  return session;
}

async function unavailableOnFailure<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof AppServerOperationError) throw error;
    if (error instanceof DomainError && error.code === "CLOUD_REVIEW_CONFLICT")
      throw new AppServerOperationError(409, "conflict", error.message, error.code);
    throw new AppServerOperationError(503, "server_unavailable", "Session metadata is unavailable");
  }
}
