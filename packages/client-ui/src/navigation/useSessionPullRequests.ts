import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HostedSessionPullRequestsResponse } from "@legioncode/sdk";

type Session = { id: string; updatedAt: string };

const CACHE_TTL_MS = 30_000;
const REQUEST_CONCURRENCY = 2;

type PullRequestResult = HostedSessionPullRequestsResponse;
type CachedResult = { key: string; fetchedAt: number; result: PullRequestResult };
type AccountScope = { readonly accountId: string | null };
type SessionPriority = { readonly scope: AccountScope; readonly sessionId: string | null };
const MAX_CACHE_ENTRIES = 300;

function resultKey(accountId: string, session: Session): string {
  return `${accountId}\0${session.id}\0${session.updatedAt}`;
}

/** Loads verified PR metadata only for rows the sidebar has made visible. */
export function useSessionPullRequests(
  sessions: readonly Session[],
  accountId: string | null,
  getSessionPullRequests: (id: string, signal: AbortSignal) => Promise<PullRequestResult>,
  activeSessionId?: string | null,
) {
  const [visibleRows, setVisibleRows] = useState<ReadonlySet<string>>(() => new Set());
  const handleVisibleSessionChange = useCallback((id: string, visible: boolean) => {
    setVisibleRows(current => {
      if (current.has(id) === visible) return current;
      const next = new Set(current);
      if (visible) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const visibleSessionIds = useMemo(() => activeSessionId
    ? new Set(visibleRows).add(activeSessionId) : visibleRows, [visibleRows, activeSessionId]);
  const accountScope = useMemo<AccountScope>(() => ({ accountId }), [accountId]);
  const currentAccount = useRef<AccountScope | null>(null);
  const [priority, setPriority] = useState<SessionPriority | null>(null);
  const refreshRequest = useRef<SessionPriority | null>(null);
  const [cacheRevision, setCacheRevision] = useState(0);
  const cacheRef = useRef(new Map<string, CachedResult>());
  const visibleKey = useMemo(() => Array.from(visibleSessionIds).sort().join("\0"), [visibleSessionIds]);
  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);

  const saveResult = useCallback((sessionId: string, cached: CachedResult) => {
    // Keep one generation per session, newest last for bounded eviction.
    // Readers still check both account and update time in the stored key.
    cacheRef.current.delete(sessionId);
    cacheRef.current.set(sessionId, cached);
    while (cacheRef.current.size > MAX_CACHE_ENTRIES) {
      const oldestKey = cacheRef.current.keys().next().value;
      if (oldestKey === undefined) break;
      cacheRef.current.delete(oldestKey);
    }
  }, []);

  // A cached absence cannot authorize Create PR while its replacement is pending.
  const invalidateResult = useCallback((sessionId: string) => {
    if (cacheRef.current.delete(sessionId)) setCacheRevision(revision => revision + 1);
  }, []);

  useLayoutEffect(() => {
    currentAccount.current = accountScope;
    cacheRef.current.clear();
    setCacheRevision((revision) => revision + 1);
    return () => {
      currentAccount.current = null;
    };
  }, [accountScope]);

  useLayoutEffect(() => {
    if (!accountId || currentAccount.current !== accountScope) return;
    const controller = new AbortController();
    let generationCurrent = true;
    const ids = visibleKey ? visibleKey.split("\0") : [];
    const refresh = refreshRequest.current?.scope === accountScope ? refreshRequest.current : null;
    const prioritySessionId = priority?.scope === accountScope ? priority.sessionId : null;
    const orderedIds = prioritySessionId && ids.includes(prioritySessionId)
      ? [prioritySessionId, ...ids.filter((id) => id !== prioritySessionId)]
      : ids;
    const now = Date.now();
    const pending = orderedIds.flatMap((id) => {
      const session = sessionsById.get(id);
      if (!session) return [];
      const key = resultKey(accountId, session);
      const cached = cacheRef.current.get(id);
      const requestedRefresh = refresh?.sessionId === id ? refresh : null;
      if (!requestedRefresh && cached?.key === key && now - cached.fetchedAt < CACHE_TTL_MS) return [];
      if (cached?.key === key) invalidateResult(id);
      return [{ id, key, requestedRefresh }];
    });
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (generationCurrent && nextIndex < pending.length) {
        const entry = pending[nextIndex++];
        if (!entry) return;
        let result: PullRequestResult;
        try {
          result = await getSessionPullRequests(entry.id, controller.signal);
          if (result.sessionId !== entry.id) throw new Error("Pull request response belongs to another session");
        } catch {
          result = { status: "unavailable", sessionId: entry.id };
        }
        if (!generationCurrent || controller.signal.aborted || currentAccount.current !== accountScope) return;
        const currentRefresh = refreshRequest.current;
        // A click supersedes an older fetch immediately, before its effect cleanup.
        if (currentRefresh?.scope === accountScope && currentRefresh.sessionId === entry.id &&
            currentRefresh !== entry.requestedRefresh) continue;
        if (entry.requestedRefresh && currentRefresh === entry.requestedRefresh) refreshRequest.current = null;
        saveResult(entry.id, { key: entry.key, fetchedAt: Date.now(), result });
        setCacheRevision((revision) => revision + 1);
      }
    };
    // Let a menu-open refresh in this layout pass supersede the expired batch before dispatch.
    if (pending.length) queueMicrotask(() => {
      for (let i = 0; i < Math.min(REQUEST_CONCURRENCY, pending.length); i++) void worker();
    });
    return () => {
      generationCurrent = false;
      controller.abort();
    };
  }, [accountId, accountScope, priority, invalidateResult, saveResult, sessionsById, visibleKey, getSessionPullRequests]);

  const prioritizeSession = useCallback((sessionId: string | null, refresh = false) => {
    if (!accountScope.accountId || currentAccount.current !== accountScope) return;
    const next = { scope: accountScope, sessionId };
    if (refresh && sessionId) {
      invalidateResult(sessionId);
      refreshRequest.current = next;
      setPriority(next);
      return;
    }
    setPriority((current) => current?.scope === accountScope && current.sessionId === sessionId ? current : next);
  }, [accountScope, invalidateResult]);

  const pullRequestsBySessionId = useMemo(() => {
    const results = new Map<string, PullRequestResult>();
    if (!accountId) return results;
    for (const sessionId of visibleSessionIds) {
      const session = sessionsById.get(sessionId);
      const cached = cacheRef.current.get(sessionId);
      if (session && cached?.key === resultKey(accountId, session)) results.set(sessionId, cached.result);
    }
    return results;
  }, [accountId, cacheRevision, sessionsById, visibleSessionIds]);

  return { pullRequestsBySessionId, prioritizeSession, handleVisibleSessionChange };
}
