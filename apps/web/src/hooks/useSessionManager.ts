import * as SessionMetadata from "../services/api/sessionMetadata";
// apps/web/src/hooks/useSessionManager.ts
/**
 * useSessionManager Hook
 *
 * Manages session lifecycle with v2 schema for multi-session isolation.
 * Uses SessionStateService for persistence.
 * Enforces session-scoped storage keys and run ID isolation.
 *
 * @module hooks/useSessionManager
 */

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { cloudSessionPollMs, newChatProductMode, persistProductMode, readDevicePreferences, useForegroundRefresh } from "@legioncode/client-ui";
import { DEFAULT_RUN_MODE, type RunMode } from "@repo/shared-types";
import type { AgentSession } from "../types/session";
import { normalizeSessionRunMode } from "../services/sessionRunMode";
import { SessionStateService } from "../services/SessionStateService";
import { createRunId, isCanonicalRunId } from "../lib/run-id";
import { mergeServerSessionProjection } from "./session-title-ordering";
import { usePendingTitleProjectionRefresh } from "./usePendingTitleProjectionRefresh";
import {
  loadRepositoryFolderPreferences,
  persistRepositoryFolderPreferences,
  setRepositoryFolderHidden,
  setRepositoryFolderLabel,
  type RepositoryFolderPreferences,
} from "../lib/repository-folder-preferences";

export type { AgentSession } from "../types/session";
export type SessionHydrationStatus = "idle" | "loading" | "ready" | "failed";

interface UseSessionManagerOptions {
  hydrateFromServer?: boolean;
  accountId?: string;
}

function createSessionsMap(
  sessions: AgentSession[],
): Record<string, AgentSession> {
  return Object.fromEntries(sessions.map((session) => [session.id, session]));
}

function sortSessions(sessions: AgentSession[]): AgentSession[] {
  return [...sessions].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

function resolveActiveSessionId(
  activeSessionId: string | null,
  sessions: AgentSession[],
): string | null {
  if (sessions.some((session) => session.id === activeSessionId)) {
    return activeSessionId;
  }
  // A different tab may already be composing the first turn of an idle
  // session. Its preallocated run ID does not make it a conversation.
  // Only restore such drafts through an explicit selection or a tab reload.
  return sessions.find(session =>
    session.status !== "idle" || session.threadId || session.lastTerminalTurnId ||
    session.waitingForInputTurnId,
  )?.id ?? null;
}

function mergeRepositories(
  currentRepositories: string[],
  serverRepositories: Array<string | null>,
): string[] {
  const normalizedServerRepositories = serverRepositories.filter(
    (repository): repository is string =>
      repository !== null && repository.trim().length > 0,
  );
  return Array.from(
    new Set([...currentRepositories, ...normalizedServerRepositories]),
  );
}

function replaceSessionById(
  sessions: AgentSession[],
  updatedSession: AgentSession,
): AgentSession[] {
  const index = sessions.findIndex((session) => session.id === updatedSession.id);
  if (index < 0) return sessions;
  const current = sessions[index]!;
  const merged = mergeProjectionIfChanged(current, updatedSession);
  if (merged === current) return sessions;
  const next = sessions.slice();
  next[index] = merged;
  return next;
}

function reconcileSessionPersistence(
  sessions: AgentSession[],
  sessionId: string,
  persisted: AgentSession | null,
  persistenceStatus: NonNullable<AgentSession["persistenceStatus"]>,
): AgentSession[] {
  const current = sessions.find((session) => session.id === sessionId);
  if (!current) return sessions;
  const next = persisted
    ? { ...persisted, ...current, persistenceStatus }
    : { ...current, persistenceStatus };
  return replaceSessionById(sessions, next);
}

function retainSessionActivity(current: AgentSession, incoming: AgentSession): AgentSession {
  // Metadata mutations do not include activity. Keep the last list projection
  // until its terminal turn or active attempt changes.
  const terminal = incoming.lastTerminalTurn;
  const previousTerminal = current.lastTerminalTurn;
  const retainTerminal =
    previousTerminal &&
    (terminal === undefined
      ? previousTerminal.turnId === incoming.lastTerminalTurnId
      : terminal?.turnId === previousTerminal.turnId &&
        terminal.finishedAt === previousTerminal.finishedAt &&
        terminal.outcome === previousTerminal.outcome);
  const review = incoming.activityReview;
  const previousReview = current.activityReview;
  const retainReview = review === undefined || (
    review !== null && previousReview?.turnId === review.turnId &&
    previousReview.settledAt === review.settledAt
  );
  const retainContext = current.activityContext && (
    incoming.activityContext
      ? incoming.activityContext.harness === current.activityContext.harness &&
        incoming.activityContext.environmentName === current.activityContext.environmentName
      : current.lastTerminalTurnId === incoming.lastTerminalTurnId && current.activeRunId === incoming.activeRunId
  );
  const retainInput = incoming.waitingForInputTurnId === undefined &&
    incoming.activeRunId === current.activeRunId &&
    (incoming.status === "running" || incoming.status === "waiting_for_approval");
  // Compare server snapshots. The open transcript can project its replay run
  // into activeRunId even after the server has marked that run as settled.
  const before = current.hostedWorker;
  const after = incoming.hostedWorker;
  const retainDraftMode = before && after && before.userId === after.userId &&
    before.workspaceId === after.workspaceId && before.threadId === after.threadId &&
    before.latestRunId === after.latestRunId && before.activeRunId === after.activeRunId &&
    before.lastTerminalTurnId === after.lastTerminalTurnId && before.mode === after.mode &&
    current.mode !== incoming.mode && normalizeSessionRunMode(before.mode) === incoming.mode;
  return {
    ...incoming,
    ...(retainDraftMode ? { mode: current.mode } : {}),
    ...(current.lastTerminalTurnId && current.lastTerminalTurnId === incoming.lastTerminalTurnId &&
      current.lastAcknowledgedTerminalTurnId === current.lastTerminalTurnId
      ? { lastAcknowledgedTerminalTurnId: current.lastAcknowledgedTerminalTurnId }
      : {}),
    ...(retainContext ? { activityContext: current.activityContext } : {}),
    ...(retainTerminal ? { lastTerminalTurn: previousTerminal } : {}),
    ...(retainReview && previousReview !== undefined ? { activityReview: previousReview } : {}),
    ...(retainInput && current.waitingForInputTurnId !== undefined
      ? { waitingForInputTurnId: current.waitingForInputTurnId }
      : {}),
  };
}

function mergeProjectionIfChanged(
  current: AgentSession,
  incoming: AgentSession,
): AgentSession {
  const merged = mergeServerSessionProjection(current, retainSessionActivity(current, incoming));
  const keys = Object.keys(current) as Array<keyof AgentSession>;
  const unchanged =
    keys.length === Object.keys(merged).length &&
    keys.every((key) => {
      const currentValue = current[key];
      const mergedValue = merged[key];
      if (Array.isArray(currentValue) && Array.isArray(mergedValue)) {
        return (
          currentValue.length === mergedValue.length &&
          currentValue.every((value, index) => value === mergedValue[index])
        );
      }
      return currentValue === mergedValue;
    });
  return unchanged ? current : merged;
}

function parseIsoTimestamp(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function mergeHydratedSessions(
  serverSessions: AgentSession[],
  currentSessions: AgentSession[],
): AgentSession[] {
  const merged = new Map<string, AgentSession>();
  serverSessions.forEach((session) => merged.set(session.id, session));
  currentSessions.forEach((session) => {
    const serverSession = merged.get(session.id);
    if (!serverSession) {
      merged.set(session.id, session);
      return;
    }
    merged.set(
      session.id,
      mergeServerSessionProjection(session, serverSession),
    );
  });
  return sortSessions(Array.from(merged.values()));
}

function findNextVisibleSession(
  sessions: AgentSession[],
  archivedSessionId: string,
): AgentSession | null {
  return (
    sessions
      .filter((session) => session.id !== archivedSessionId)
      .filter((session) => session.archivedAt === null)
      .sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt),
      )[0] ?? null
  );
}

interface HydrationSessionCreationWindow {
  confirmedSessionIds: Set<string>;
}

export function useSessionManager(options: UseSessionManagerOptions = {}) {
  const hydrateFromServer = options.hydrateFromServer ?? true;
  const activityAccountId = options.accountId ?? null;
  const [pendingActiveSessionId] = useState(() =>
    SessionStateService.loadActiveSessionId(),
  );
  const [sessions, setSessions] = useState<AgentSession[]>(() => {
    return [];
  });
  const [sessionHydrationStatus, setSessionHydrationStatus] =
    useState<SessionHydrationStatus>(() =>
      hydrateFromServer ? "loading" : "idle",
    );
  const sessionsRef = useRef<AgentSession[]>(sessions);
  const hydrationCreationWindowRef =
    useRef<HydrationSessionCreationWindow | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const activeSelectionChangedRef = useRef(false);
  const localMutationVersionRef = useRef(0);
  const pendingUpdates = useRef(new Set<string>());
  // Pending titles, focus and active-session polls read the same account list.
  // Share only overlapping reads. Explicit post-mutation reads stay fresh.
  const readProjections = useMemo(() => {
    let pending: ReturnType<typeof SessionMetadata.hydrateSessionsFromServer> | undefined;
    const bases = new WeakMap<Record<string, AgentSession>, Set<AgentSession>>();
    const read = () => {
      if (!hydrateFromServer) return Promise.reject(new DOMException("Session scope is inactive.", "AbortError"));
      if (pending) return pending;
      const base = new Set(sessionsRef.current.filter((session) => !pendingUpdates.current.has(session.id)));
      pending = SessionMetadata.hydrateSessionsFromServer(options.accountId)
        .then((rows) => {
          bases.set(rows, base);
          return rows;
        })
        .finally(() => { pending = undefined; });
      return pending;
    };
    return Object.assign(read, { inFlight: () => pending, bases });
  }, [options.accountId, hydrateFromServer]);
  const currentReader = useRef(readProjections);
  currentReader.current = readProjections;
  const isMountedRef = useRef(true);
  const activityAccountIdRef = useRef(activityAccountId);
  activityAccountIdRef.current = activityAccountId;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Persist activeSessionId to survive refreshes
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  // The v3 session snapshot is a read-only recovery cache. Persist only the
  // per-tab selection after the server has supplied its owned session list.
  const sessionsMap = useMemo(() => createSessionsMap(sessions), [sessions]);
  useEffect(() => {
    const refActiveSessionId = activeSessionIdRef.current;
    const effectiveActiveSessionId =
      refActiveSessionId && sessionsMap[refActiveSessionId]
        ? refActiveSessionId
        : activeSessionId;

    sessionsRef.current = sessions;
    if (sessionHydrationStatus !== "ready") return;
    activeSessionIdRef.current = effectiveActiveSessionId;
    SessionStateService.saveActiveSessionId(
      effectiveActiveSessionId,
      sessionsMap,
    );
  }, [activeSessionId, sessions, sessionsMap, sessionHydrationStatus]);

  const selectActiveSession = useCallback((sessionId: string | null): void => {
    activeSessionIdRef.current = sessionId;
    activeSelectionChangedRef.current = true;
    if (sessionHydrationStatus !== "ready") return;
    localMutationVersionRef.current += 1;
    setActiveSessionId(sessionId);
  }, [sessionHydrationStatus]);

  const [repositories, setRepositories] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("legioncode_repositories");
      const parsed = saved ? JSON.parse(saved) : [];

      if (Array.isArray(parsed)) {
        // Remove the former projectless label from this UI-only project cache.
        return parsed.filter((repository): repository is string =>
          typeof repository === "string" &&
          repository !== "New Project" && repository.trim().length > 0,
        );
      }
      return [];
    } catch {
      return [];
    }
  });
  const repositoriesRef = useRef(repositories);
  const [repositoryFolderPreferences, setRepositoryFolderPreferences] =
    useState<RepositoryFolderPreferences>(loadRepositoryFolderPreferences);
  const repositoryFolderPreferencesRef = useRef(repositoryFolderPreferences);
  const updateRepositoryFolderPreferences = useCallback(
    (update: (preferences: RepositoryFolderPreferences) => RepositoryFolderPreferences) => {
      const next = update(repositoryFolderPreferencesRef.current);
      repositoryFolderPreferencesRef.current = next;
      setRepositoryFolderPreferences(next);
      persistRepositoryFolderPreferences(next);
    },
    [],
  );
  const rememberRepository = useCallback((repository: string | null) => {
    if (repository === null) return;
    if (repositoriesRef.current.includes(repository)) return;
    const next = [...repositoriesRef.current, repository];
    repositoriesRef.current = next;
    setRepositories(next);
    try {
      localStorage.setItem("legioncode_repositories", JSON.stringify(next));
    } catch {
      // Repository discovery remains available from the canonical session list.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let hydrationCreationWindow: HydrationSessionCreationWindow | null = null;

    async function hydrateServerSessions(): Promise<void> {
      if (!hydrateFromServer) {
        setSessionHydrationStatus("idle");
        return;
      }

      setSessionHydrationStatus("loading");
      const currentHydrationCreationWindow: HydrationSessionCreationWindow = {
        confirmedSessionIds: new Set(),
      };
      hydrationCreationWindow = currentHydrationCreationWindow;
      hydrationCreationWindowRef.current = currentHydrationCreationWindow;
      const hydrationVersion = localMutationVersionRef.current;
      try {
        const serverSessions =
          await SessionMetadata.hydrateSessionsFromServer(options.accountId);
        if (cancelled) {
          return;
        }
        const serverSessionList = sortSessions(Object.values(serverSessions));
        const hasLocalMutation =
          localMutationVersionRef.current !== hydrationVersion;
        const sessionsCreatedDuringHydration = sessionsRef.current.filter(
          (session) =>
            currentHydrationCreationWindow.confirmedSessionIds.has(session.id),
        );
        const nextSessions = hasLocalMutation
          ? mergeHydratedSessions(
              serverSessionList,
              sessionsCreatedDuringHydration,
            )
          : serverSessionList;

        const requestedActiveSessionId =
          activeSelectionChangedRef.current || hasLocalMutation
            ? activeSessionIdRef.current
            : pendingActiveSessionId;
        const nextActiveSessionId = resolveActiveSessionId(
          requestedActiveSessionId,
          nextSessions,
        );
        sessionsRef.current = nextSessions;
        activeSessionIdRef.current = nextActiveSessionId;
        setSessions(nextSessions);
        setActiveSessionId(nextActiveSessionId);

        if (nextSessions.length > 0) {
          setRepositories((current) => {
            const next = mergeRepositories(
              current,
              nextSessions.map((session) => session.repository),
            );
            repositoriesRef.current = next;
            return next;
          });
        }
        if (
          hydrationCreationWindowRef.current === currentHydrationCreationWindow
        ) {
          hydrationCreationWindowRef.current = null;
        }
        setSessionHydrationStatus("ready");
      } catch (error) {
        console.warn("[useSessionManager] Failed to hydrate sessions:", error);
        if (!cancelled) {
          const sessionsCreatedDuringHydration = sessionsRef.current.filter(
            (session) =>
              currentHydrationCreationWindow.confirmedSessionIds.has(
                session.id,
              ),
          );
          const createdSessionIds = new Set(
            sessionsCreatedDuringHydration.map((session) => session.id),
          );
          const activeCreatedSessionId = activeSessionIdRef.current &&
            createdSessionIds.has(activeSessionIdRef.current)
            ? activeSessionIdRef.current
            : null;
          sessionsRef.current = sessionsCreatedDuringHydration;
          activeSessionIdRef.current = activeCreatedSessionId;
          setSessions(sessionsCreatedDuringHydration);
          setActiveSessionId(activeCreatedSessionId);
          if (
            hydrationCreationWindowRef.current === currentHydrationCreationWindow
          ) {
            hydrationCreationWindowRef.current = null;
          }
          setSessionHydrationStatus("failed");
        }
      }
    }

    void hydrateServerSessions();

    return () => {
      cancelled = true;
      if (
        hydrationCreationWindow &&
        hydrationCreationWindowRef.current === hydrationCreationWindow
      ) {
        hydrationCreationWindowRef.current = null;
      }
    };
  }, [hydrateFromServer, pendingActiveSessionId, options.accountId]);

  const mergeServerSessions = useCallback(
    (
      serverSessions: Awaited<
        ReturnType<typeof SessionMetadata.hydrateSessionsFromServer>
      >,
    ) => {
      const base = readProjections.bases.get(serverSessions);
      if (!base) return;
      readProjections.bases.delete(serverSessions);
      setSessions((current) => {
        if (currentReader.current !== readProjections) return current;
        const incoming = new Map(Object.entries(serverSessions));
        const next: AgentSession[] = [];
        for (const session of current) {
          const row = incoming.get(session.id);
          incoming.delete(session.id);
          // Never replace an optimistic update or a newer live projection.
          if (!base.has(session) || pendingUpdates.current.has(session.id)) {
            next.push(session);
          } else if (row) {
            next.push(mergeProjectionIfChanged(session, row));
          } else if (session.id === activeSessionIdRef.current || session.archivedAt ||
              session.persistenceStatus !== "saved") {
            // A remotely archived chat must not displace an open draft.
            next.push(session);
          }
        }
        for (const row of incoming.values()) {
          if (!pendingUpdates.current.has(row.id)) next.push(row);
        }
        if (next.length === current.length && next.every((session, index) => session === current[index]))
          return current;
        sessionsRef.current = next;
        return next;
      });
    },
    [readProjections],
  );
  usePendingTitleProjectionRefresh({
    enabled: hydrateFromServer && sessionHydrationStatus === "ready",
    sessions,
    readProjection: readProjections,
    onServerSessions: mergeServerSessions,
  });

  const refreshSessionProjections = useCallback(async (reason?: "resume" | "poll" | "writer"): Promise<void> => {
    try {
      const serverSessions = await readProjections();
      if (isMountedRef.current && currentReader.current === readProjections) {
        mergeServerSessions(serverSessions);
      } else if (reason === "writer") {
        throw new Error("The active workspace changed.");
      }
    } catch (error) {
      if (reason === "writer") throw error;
      console.warn("[useSessionManager] Failed to refresh session projections:", error);
    }
  }, [readProjections, mergeServerSessions]);

  useForegroundRefresh({
    enabled: hydrateFromServer && sessionHydrationStatus === "ready",
    refresh: refreshSessionProjections,
    pollMs: cloudSessionPollMs(sessions),
  });

  /** Persist the conversation before exposing it. Projectless drafts have no run. */
  const createSession = useCallback(
    async (
      name?: string,
      repository: string | null = null,
      mode: RunMode = DEFAULT_RUN_MODE,
      workspaceId?: string,
      setupSessionId?: string,
    ) => {
      const sessionName = typeof name === "string" ? name : `New Task`;

      // Use SessionStateService to create session with proper structure
      const newSession = SessionStateService.createSession(
        sessionName,
        repository,
        "idle",
        mode,
      );
      if (setupSessionId) newSession.id = setupSessionId;
      if (workspaceId) newSession.workspaceId = workspaceId;

      // Admission requires the owned conversation to exist before it is visible
      // to setup/submit callers. A failed create must not publish a local session.
      const activeHydrationWindow = hydrationCreationWindowRef.current;
      pendingUpdates.current.add(newSession.id);
      const confirmedSession = await SessionMetadata.persistSession(newSession)
        .finally(() => pendingUpdates.current.delete(newSession.id));
      if (
        confirmedSession.id !== newSession.id ||
        confirmedSession.activeRunId !== newSession.activeRunId ||
        (confirmedSession.workspaceId ?? null) !== (newSession.workspaceId ?? null) ||
        confirmedSession.repository !== newSession.repository ||
        confirmedSession.mode !== newSession.mode ||
        !SessionStateService.validateSession(confirmedSession)
      ) {
        throw new Error("Session creation response did not match the request");
      }
      // Seed only the new, confirmed session. Explicit draft handoffs take precedence.
      persistProductMode(confirmedSession.id, setupSessionId ? "ask_always" :
        newChatProductMode(readDevicePreferences().newChatPermissions));
      rememberRepository(repository);
      if (repository !== null) {
        updateRepositoryFolderPreferences((preferences) =>
          setRepositoryFolderHidden(preferences, repository, false),
        );
      }
      if (
        activeHydrationWindow &&
        hydrationCreationWindowRef.current === activeHydrationWindow
      ) {
        activeHydrationWindow.confirmedSessionIds.add(newSession.id);
      }
      const nextSessions = [
        ...sessionsRef.current.filter((item) => item.id !== confirmedSession.id),
        confirmedSession,
      ];
      const sessionsMap = createSessionsMap(nextSessions);

      SessionStateService.saveActiveSessionId(newSession.id, sessionsMap);

      sessionsRef.current = nextSessions;
      activeSessionIdRef.current = newSession.id;
      localMutationVersionRef.current += 1;
      setSessions(nextSessions);
      setActiveSessionId(newSession.id);
      return confirmedSession.id;
    },
    [rememberRepository, updateRepositoryFolderPreferences],
  );

  const retrySessionPersistence = useCallback(
    async (id: string): Promise<void> => {
      const current = sessionsRef.current.find((session) => session.id === id);
      if (!current || current.persistenceStatus !== "failed") return;
      const savingSession = {
        ...current,
        persistenceStatus: "saving" as const,
      };
      let next = replaceSessionById(sessionsRef.current, savingSession);
      sessionsRef.current = next;
      setSessions(next);
      try {
        const serverSession =
          await SessionMetadata.persistSession(savingSession);
        next = reconcileSessionPersistence(
          sessionsRef.current,
          id,
          serverSession,
          "saved",
        );
      } catch (error) {
        console.warn("[useSessionManager] Session retry failed:", error);
        next = reconcileSessionPersistence(
          sessionsRef.current,
          id,
          null,
          "failed",
        );
      }
      sessionsRef.current = next;
      setSessions(next);
    },
    [],
  );

  /**
   * Generate a canonical run ID for execution.
   * Note: Most use cases should use session.activeRunId instead
   */
  const generateRunId = useCallback(() => {
    return createRunId();
  }, []);

  const addRepository = useCallback((repository: string) => {
    rememberRepository(repository);
    updateRepositoryFolderPreferences((preferences) =>
      setRepositoryFolderHidden(preferences, repository, false),
    );
  }, [rememberRepository, updateRepositoryFolderPreferences]);

  const removeRepository = useCallback((repository: string) => {
    updateRepositoryFolderPreferences((preferences) =>
      setRepositoryFolderHidden(preferences, repository, true),
    );
  }, [updateRepositoryFolderPreferences]);

  const renameRepository = useCallback((repositoryId: string, label: string) => {
    updateRepositoryFolderPreferences((preferences) =>
      setRepositoryFolderLabel(preferences, repositoryId, label),
    );
  }, [updateRepositoryFolderPreferences]);

  /**
   * Archive a session so it leaves normal navigation without deleting run state.
   */
  const archiveSession = useCallback(async (id: string): Promise<boolean> => {
    const previousSessions = sessionsRef.current;
    const previousSession = previousSessions.find((session) => session.id === id);
    if (!previousSession) return false;
    const activeSessionIdBefore = activeSessionIdRef.current;
    const archivedAt = new Date().toISOString();
    const optimisticSessions = previousSessions.map((session) =>
      session.id === id
        ? { ...session, pinnedAt: null, archivedAt, updatedAt: archivedAt }
        : session,
    );
    const nextActive = findNextVisibleSession(optimisticSessions, id);

    sessionsRef.current = optimisticSessions;
    setSessions(optimisticSessions);
    if (activeSessionIdBefore === id) {
      activeSessionIdRef.current = nextActive?.id ?? null;
      activeSelectionChangedRef.current = true;
      localMutationVersionRef.current += 1;
      setActiveSessionId(nextActive?.id ?? null);
    }

    pendingUpdates.current.add(id);
    try {
      const serverSession = await SessionMetadata.archiveSession(id);
      if (serverSession.id !== id) {
        throw new Error("Session archive response id mismatch");
      }
      setSessions((current) => {
        const next = replaceSessionById(current, serverSession);
        sessionsRef.current = next;
        return next;
      });
      return true;
    } catch (error) {
      console.warn("[useSessionManager] Failed to archive session:", error);
      const rolledBackSessions = sessionsRef.current.map((session) =>
        session.id === id ? previousSession : session,
      );
      sessionsRef.current = rolledBackSessions;
      setSessions(rolledBackSessions);
      if (
        activeSessionIdBefore === id &&
        activeSessionIdRef.current === (nextActive?.id ?? null)
      ) {
        activeSessionIdRef.current = id;
        activeSelectionChangedRef.current = true;
        setActiveSessionId(id);
      }
      return false;
    } finally {
      pendingUpdates.current.delete(id);
    }
  }, []);

  const removeSession = useCallback(
    (id: string) => {
      void archiveSession(id);
    },
    [archiveSession],
  );

  const reconcileSessionMutation = useCallback(
    async (
      id: string,
      optimisticUpdate: (session: AgentSession) => AgentSession,
      persist: () => Promise<AgentSession>,
      source?: "drop",
    ): Promise<void> => {
      const previousSessions = sessionsRef.current;
      const optimisticSessions = previousSessions.map((session) =>
        session.id === id ? optimisticUpdate(session) : session,
      );

      sessionsRef.current = optimisticSessions;
      setSessions(optimisticSessions);

      pendingUpdates.current.add(id);
      try {
        const serverSession = await persist();
        if (serverSession.id !== id) {
          throw new Error("Session metadata response id mismatch");
        }
        setSessions((current) => {
          const next = replaceSessionById(current, serverSession);
          sessionsRef.current = next;
          return next;
        });
      } catch (error) {
        console.warn(
          "[useSessionManager] Failed to update session metadata:",
          error,
        );
        const previous = previousSessions.find((item) => item.id === id);
        if (previous) {
          const restored = sessionsRef.current.map((item) => item.id === id ? previous : item);
          sessionsRef.current = restored;
          setSessions(restored);
        }
        if (source === "drop") throw error;
      } finally {
        pendingUpdates.current.delete(id);
      }
    },
    [],
  );

  const renameSession = useCallback(
    async (id: string, title: string): Promise<void> => {
      const trimmedTitle = title.trim().slice(0, 80);
      if (!trimmedTitle) {
        throw new Error("Chat title cannot be empty");
      }
      const serverSession = await SessionMetadata.renameSessionTitle(
        id,
        trimmedTitle,
      );
      if (serverSession.id !== id) {
        throw new Error("Session metadata response id mismatch");
      }
      setSessions((current) => {
        const target = current.find((session) => session.id === id);
        if (!target) return current;
        const mergedTitle = mergeServerSessionProjection(target, serverSession);
        const currentUpdatedAt = parseIsoTimestamp(target.updatedAt);
        const serverUpdatedAt = parseIsoTimestamp(serverSession.updatedAt);
        const updatedTarget: AgentSession = {
          ...target,
          name: mergedTitle.name,
          titleSource: mergedTitle.titleSource,
          titleVersion: mergedTitle.titleVersion,
          titleStatus: mergedTitle.titleStatus,
          updatedAt:
            serverUpdatedAt !== null &&
            (currentUpdatedAt === null || serverUpdatedAt > currentUpdatedAt)
              ? serverSession.updatedAt
              : target.updatedAt,
        };
        const next = current.map((session) =>
          session.id === id ? updatedTarget : session,
        );
        sessionsRef.current = next;
        return next;
      });
    },
    [],
  );

  const refreshSessionProjection = useCallback(
    async (id: string, terminal?: { runId: string; status: AgentSession["status"] }): Promise<void> => {
      if (!hydrateFromServer) return;
      const scopeIsCurrent = () =>
        isMountedRef.current && currentReader.current === readProjections;
      try {
        if (terminal) {
          // Start a fresh read after any poll that began before terminal delivery.
          await readProjections.inFlight()?.catch(() => undefined);
        }
        if (!scopeIsCurrent()) return;
        const previous = sessionsRef.current.find((session) => session.id === id);
        const serverSessions =
          await SessionMetadata.hydrateSessionsFromServer(options.accountId);
        const serverSession = serverSessions[id];
        if (!serverSession || !scopeIsCurrent()) return;
        setSessions((current) => {
          if (!scopeIsCurrent()) return current;
          const target = current.find((session) => session.id === id);
          if (target !== previous || pendingUpdates.current.has(id)) return current;
          if (!target && !terminal && !serverSession.archivedAt &&
              options.accountId && serverSession.dispatch?.owner === options.accountId) {
            // The dispatch was created outside this session manager. Publish
            // the verified server row without changing the selected task.
            const next = [serverSession, ...current];
            sessionsRef.current = next;
            return next;
          }
          if (terminal) {
            if (
              target?.latestRunId !== terminal.runId ||
              target.status !== terminal.status ||
              serverSession.latestRunId !== terminal.runId ||
              serverSession.activeRunId !== null
            ) return current;
          }
          const next = replaceSessionById(current, serverSession);
          sessionsRef.current = next;
          return next;
        });
      } catch (error) {
        if (scopeIsCurrent()) {
          console.warn(
            "[useSessionManager] Failed to refresh session projection:",
            error,
          );
        }
      }
    },
    [readProjections, hydrateFromServer, options.accountId],
  );

  const pinSession = useCallback(
    async (id: string, source?: "drop"): Promise<void> => {
      await reconcileSessionMutation(
        id,
        (session) => ({
          ...session,
          pinnedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
        () => SessionMetadata.pinSession(id),
        source,
      );
    },
    [reconcileSessionMutation],
  );

  const unpinSession = useCallback(
    async (id: string, source?: "drop"): Promise<void> => {
      await reconcileSessionMutation(
        id,
        (session) => ({
          ...session,
          pinnedAt: null,
          updatedAt: new Date().toISOString(),
        }),
        () => SessionMetadata.unpinSession(id),
        source,
      );
    },
    [reconcileSessionMutation],
  );

  const unarchiveSession = useCallback(
    async (id: string): Promise<void> => {
      await reconcileSessionMutation(
        id,
        (session) => ({
          ...session,
          archivedAt: null,
          updatedAt: new Date().toISOString(),
        }),
        () => SessionMetadata.unarchiveSession(id),
      );
    },
    [reconcileSessionMutation],
  );

  const acknowledgeSession = useCallback(async (id: string): Promise<void> => {
    const session = sessionsRef.current.find(
      (candidate) => candidate.id === id,
    );
    const terminalTurnId = session?.lastTerminalTurnId;
    if (
      !terminalTurnId ||
      terminalTurnId === session?.lastAcknowledgedTerminalTurnId
    ) {
      return;
    }

    const previousAcknowledgedTurnId =
      session.lastAcknowledgedTerminalTurnId ?? null;
    const updateAcknowledgement = (
      current: AgentSession,
      acknowledgedTurnId: string | null,
    ): AgentSession => ({
      ...current,
      lastAcknowledgedTerminalTurnId: acknowledgedTurnId,
    });

    // A read receipt is not thread activity. Keep title ordering metadata
    // untouched while optimistically clearing the unread marker.
    setSessions((current) => {
      const next = current.map((candidate) =>
        candidate.id === id && candidate.lastTerminalTurnId === terminalTurnId
          ? updateAcknowledgement(candidate, terminalTurnId)
          : candidate,
      );
      sessionsRef.current = next;
      return next;
    });

    try {
      const serverReceipt = await SessionMetadata.acknowledgeSessionReadReceipt(
        id,
        terminalTurnId,
      );
      if (serverReceipt.sessionId !== id) {
        throw new Error("Session read receipt response id mismatch");
      }
      if (serverReceipt.lastAcknowledgedTerminalTurnId !== terminalTurnId) {
        throw new Error("Session read receipt response turn mismatch");
      }
      setSessions((current) => {
        const next = current.map((candidate) =>
          candidate.id === id &&
          candidate.lastTerminalTurnId === terminalTurnId
            ? updateAcknowledgement(candidate, serverReceipt.lastAcknowledgedTerminalTurnId)
            : candidate,
        );
        sessionsRef.current = next;
        return next;
      });
    } catch (error) {
      console.warn("[useSessionManager] Failed to acknowledge session:", error);
      setSessions((current) => {
        const next = current.map((candidate) =>
          candidate.id === id &&
          candidate.lastAcknowledgedTerminalTurnId === terminalTurnId
            ? updateAcknowledgement(candidate, previousAcknowledgedTurnId)
            : candidate,
        );
        sessionsRef.current = next;
        return next;
      });
    }
  }, []);

  const applySessionProjection = useCallback(
    (id: string, project: (session: AgentSession) => AgentSession): boolean => {
      const current = sessionsRef.current.find((session) => session.id === id);
      if (!current) return false;
      const updated = project(current);
      if (updated === current) return false;
      if (!SessionStateService.validateSession(updated)) {
        console.warn("[useSessionManager] Rejected invalid session projection:", id);
        return false;
      }
      const next = sessionsRef.current.map((session) =>
        session.id === id ? updated : session,
      );
      sessionsRef.current = next;
      setSessions(next);
      return true;
    },
    [],
  );

  const setSessionActivityReview = useCallback(
    async (id: string, terminalTurnId: string, settled: boolean): Promise<void> => {
      if (!hydrateFromServer || !activityAccountId) {
        throw new Error("Session activity review requires an active account");
      }
      const receipt = await SessionMetadata.setSessionActivityReview(id, terminalTurnId, settled);
      if (
        receipt.sessionId !== id ||
        (settled ? receipt.activityReview?.turnId !== terminalTurnId : receipt.activityReview !== null)
      ) {
        throw new Error("Session activity review response does not match the request");
      }
      if (!isMountedRef.current || activityAccountIdRef.current !== activityAccountId) return;
      applySessionProjection(id, (session) =>
        (session.lastTerminalTurn?.turnId ?? session.lastTerminalTurnId) === terminalTurnId
          ? { ...session, activityReview: receipt.activityReview }
          : session,
      );
    },
    [activityAccountId, applySessionProjection, hydrateFromServer],
  );

  const setSessionMode = useCallback(
    (id: string, mode: RunMode) => {
      applySessionProjection(id, (session) =>
        session.mode === mode ? session : { ...session, mode },
      );
    },
    [applySessionProjection],
  );

  const recordSessionRun = useCallback(
    (id: string, runId: string) => {
      if (!isCanonicalRunId(runId)) return;
      applySessionProjection(id, (session) => {
        if (session.activeRunId === runId && session.latestRunId === runId) {
          return session;
        }
        return {
          ...session,
          activeRunId: runId,
          latestRunId: runId,
          runIds: Array.from(new Set([...session.runIds, runId])),
          ...(session.latestRunId !== runId
            ? { lastTerminalTurn: null, waitingForInputTurnId: null }
            : {}),
        };
      });
    },
    [applySessionProjection],
  );

  const applyCanonicalSessionStatus = useCallback(
    (id: string, runId: string, status: AgentSession["status"]) => {
      if (!isCanonicalRunId(runId)) return;
      const terminal = status === "completed" || status === "failed" || status === "paused";
      const applied = applySessionProjection(id, (session) => {
        if ((session.activeRunId ?? session.latestRunId) !== runId) return session;
        // The completion may be the first status observed after a fast admission.
        const awaitingTerminalProjection = terminal && session.activeRunId === runId;
        if (session.status === status && !awaitingTerminalProjection) return session;
        return awaitingTerminalProjection
          ? { ...session, status, lastTerminalTurn: null, waitingForInputTurnId: null }
          : { ...session, status };
      });
      if (terminal && applied) void refreshSessionProjection(id, { runId, status });
    },
    [applySessionProjection, refreshSessionProjection],
  );

  const applySessionWorkspaceProjection = useCallback(
    (
      id: string,
      projection: Pick<
        SessionMetadata.HostedSessionWorkspaceContext,
        "sessionId" | "workspaceId" | "threadId"
      >,
    ) => {
      if (projection.sessionId !== id) return;
      applySessionProjection(id, (session) => {
        if (
          session.workspaceId === projection.workspaceId &&
          session.threadId === projection.threadId
        ) {
          return session;
        }
        return {
          ...session,
          workspaceId: projection.workspaceId,
          threadId: projection.threadId,
        };
      });
    },
    [applySessionProjection],
  );

  return {
    sessions,
    activeSessionId,
    sessionHydrationStatus,
    repositories,
    repositoryFolderPreferences,
    setActiveSessionId: selectActiveSession,
    createSession,
    retrySessionPersistence,
    removeSession,
    renameSession,
    refreshSessionProjection,
    refreshSessionProjections,
    pinSession,
    unpinSession,
    archiveSession,
    unarchiveSession,
    acknowledgeSession,
    setSessionActivityReview,
    setSessionMode,
    recordSessionRun,
    applyCanonicalSessionStatus,
    applySessionWorkspaceProjection,
    addRepository,
    removeRepository,
    renameRepository,
    generateRunId,
  };
}
