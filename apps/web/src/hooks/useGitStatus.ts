import { useEffect, useState, useCallback, useRef } from "react";
import type { GitStatusResponse } from "@repo/shared-types";
import { useOptionalRunContext } from "./useRunContext";
import { getGitStatus } from "../services/api/gitOperations.js";
import { subscribeRuntimeBootChanges } from "../lib/runtime-boot-monitor.js";
import { RUN_SUMMARY_REFRESH_EVENT } from "../lib/run-summary-events.js";
import { logClientEvent, logClientWarning } from "../lib/client-logger.js";

export interface UseGitStatusResult {
  status: GitStatusResponse | null;
  gitAvailable: boolean;
  loading: boolean;
  error: string | null;
  refetch: (mode?: boolean | "after-mutation") => Promise<void>;
}

const statusCacheByRunId = new Map<string, GitStatusResponse>();
const statusCacheTimestampByRunId = new Map<string, number>();
const inflightByRunId = new Map<string, Promise<GitStatusResponse>>();
const requestVersionByRunId = new Map<string, number>();
const retryAfterByRunId = new Map<string, number>();
interface StatusSubscriber {
  apply(status: GitStatusResponse | null, error?: string): void;
  refresh(force: boolean): Promise<void>;
}
interface StatusGroup {
  subscribers: Set<StatusSubscriber>;
  disconnect?: () => void;
  expiry?: number;
}
const listenersByRunId = new Map<string, StatusGroup>();

const RETRY_DELAY_MS = 5000;
const STATUS_CACHE_TTL_MS = 10_000;
const MAX_INACTIVE_FILES = 256;

export function useGitStatus(
  explicitRunId?: string,
  explicitSessionId?: string,
  enabled = true,
): UseGitStatusResult {
  const { runId: contextRunId, sessionId: contextSessionId } =
    useOptionalRunContext();
  const requestedRunId = explicitRunId ?? contextRunId;
  const requestedSessionId = explicitSessionId ?? contextSessionId;
  const runId = enabled ? requestedRunId : null;
  const sessionId = enabled ? requestedSessionId : null;
  const cacheKey = runId && sessionId ? `${sessionId}:${runId}` : null;
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [gitAvailable, setGitAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeCacheKeyRef = useRef(cacheKey);
  const isActiveCacheKey = useCallback(
    (candidateCacheKey: string | null) =>
      activeCacheKeyRef.current === candidateCacheKey,
    [],
  );
  const applyStatusSnapshot = useCallback(
    (nextStatus: GitStatusResponse | null, failure?: string) => {
      setStatus(nextStatus);
      setGitAvailable(nextStatus?.gitAvailable ?? true);
      setError(failure ?? null);
    },
    [],
  );

  useEffect(() => {
    activeCacheKeyRef.current = cacheKey;
    setStatus(null);
    setGitAvailable(true);
    setLoading(false);
    setError(null);
    return () => { activeCacheKeyRef.current = null; };
  }, [cacheKey]);

  useEffect(() => {
    if (enabled) {
      return;
    }
    logClientEvent("git/status", "disabled", {
      runId: requestedRunId ?? null,
      sessionId: requestedSessionId ?? null,
    });
  }, [enabled, requestedRunId, requestedSessionId]);

  const fetchStatus = useCallback(
    async (mode: boolean | "after-mutation" = false) => {
      const force = Boolean(mode);
      const requestCacheKey = cacheKey;
      if (!runId || !sessionId || !cacheKey) {
        setLoading(false);
        applyStatusSnapshot(null);
        return;
      }

      if (!isActiveCacheKey(requestCacheKey)) {
        return;
      }
      if (mode === "after-mutation") {
        // A read started before staging cannot confirm the new index.
        clearGitStatusCache(cacheKey);
        inflightByRunId.delete(cacheKey);
        listenersByRunId.get(cacheKey)?.subscribers.forEach(({ apply }) => apply(null));
      }
      const cached = readCachedStatus(cacheKey, force);
      applyStatusSnapshot(cached.status);
      if (cached.isFresh) {
        logClientEvent("git/status", "cache-hit", {
          runId,
          fileCount: cached.status?.files.length ?? 0,
          gitAvailable: cached.status?.gitAvailable ?? null,
        });
        setLoading(false);
        return;
      }
      if (shouldSkipDueToRetry(cacheKey, force)) {
        logClientEvent("git/status", "retry-suppressed", { runId });
        return;
      }

      setLoading(true);
      setError(null);
      const group = listenersByRunId.get(cacheKey);
      const requestVersion = force
        ? incrementGitStatusRequestVersion(cacheKey)
        : getGitStatusRequestVersion(cacheKey);
      logClientEvent("git/status", "requested", {
        runId,
        force,
        requestVersion,
        cachedFileCount: cached.status?.files.length ?? 0,
      });

      try {
        const data = await getOrCreateGitStatusRequest(
          cacheKey,
          runId,
          sessionId,
        );
        if (
          !group?.subscribers.size || listenersByRunId.get(cacheKey) !== group ||
          requestVersion !== getGitStatusRequestVersion(cacheKey)
        ) {
          logClientEvent("git/status", "discarded", {
            runId,
            requestVersion,
            currentRequestVersion: getGitStatusRequestVersion(cacheKey),
            reason: isActiveCacheKey(requestCacheKey)
              ? "newer-request"
              : "scope-changed",
          });
          return;
        }

        updateCachedStatus(cacheKey, data);
        retryAfterByRunId.delete(cacheKey);
        logClientEvent("git/status", "accepted", {
          runId,
          requestVersion,
          fileCount: data.files.length,
          branch: data.branch,
          hasStaged: data.hasStaged,
          hasUnstaged: data.hasUnstaged,
          gitAvailable: data.gitAvailable,
        });
      } catch (err) {
        if (
          !group?.subscribers.size || listenersByRunId.get(cacheKey) !== group ||
          requestVersion !== getGitStatusRequestVersion(cacheKey)
        ) {
          logClientEvent("git/status", "failure-discarded", {
            runId,
            requestVersion,
          });
          return;
        }
        const message = recordGitStatusFailure(cacheKey, err);
        logClientWarning("git/status", "failed", {
          runId,
          requestVersion,
          error: message,
        });
        const last = statusCacheByRunId.get(cacheKey) ?? null;
        group.subscribers.forEach(({ apply }) => apply(last, message));
      } finally {
        if (isActiveCacheKey(requestCacheKey)) {
          setLoading(false);
        }
      }
    },
    [applyStatusSnapshot, cacheKey, isActiveCacheKey, runId, sessionId],
  );

  useEffect(() => {
    if (!cacheKey || !runId) return;
    const group: StatusGroup = listenersByRunId.get(cacheKey) ?? { subscribers: new Set() };
    window.clearTimeout(group.expiry);
    const subscriber = { apply: applyStatusSnapshot, refresh: fetchStatus };
    group.subscribers.add(subscriber);
    listenersByRunId.set(cacheKey, group);
    group.disconnect ??= subscribeToRefresh(cacheKey, runId, group);
    return () => {
      group.subscribers.delete(subscriber);
      if (group.subscribers.size) return;
      group.disconnect?.();
      delete group.disconnect;
      const release = () => {
        if (listenersByRunId.get(cacheKey) !== group || group.subscribers.size) return;
        listenersByRunId.delete(cacheKey);
        clearGitStatusCache(cacheKey);
        requestVersionByRunId.delete(cacheKey);
      };
      const remaining = (statusCacheTimestampByRunId.get(cacheKey) ?? 0) +
        STATUS_CACHE_TTL_MS - Date.now();
      const files = statusCacheByRunId.get(cacheKey)?.files.length ?? 0;
      if (remaining > 0 && files <= MAX_INACTIVE_FILES) group.expiry = window.setTimeout(release, remaining);
      else release();
    };
  }, [applyStatusSnapshot, cacheKey, fetchStatus, runId]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  return { status, gitAvailable, loading, error, refetch: fetchStatus };
}

// The workspace and review panel can observe the same run. Share one
// debounce timer and use a still-mounted subscriber when it fires.
function subscribeToRefresh(cacheKey: string, runId: string, group: StatusGroup) {
  let timer: number | undefined;
  const refresh = () => { void group.subscribers.values().next().value?.refresh(true); };
  const onSummary = (event: Event) => {
    if ((event as CustomEvent<{ runId?: string }>).detail?.runId !== runId) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 800);
  };
  const unsubscribe = subscribeRuntimeBootChanges(() => {
    window.clearTimeout(timer);
    clearGitStatusCache(cacheKey);
    inflightByRunId.delete(cacheKey);
    group.subscribers.forEach(({ apply }) => apply(null));
    refresh();
  });
  window.addEventListener(RUN_SUMMARY_REFRESH_EVENT, onSummary);
  return () => {
    unsubscribe();
    window.clearTimeout(timer);
    window.removeEventListener(RUN_SUMMARY_REFRESH_EVENT, onSummary);
  };
}

function readCachedStatus(
  cacheKey: string,
  force: boolean,
): { status: GitStatusResponse | null; isFresh: boolean } {
  const status = statusCacheByRunId.get(cacheKey) ?? null;
  const cachedAt = statusCacheTimestampByRunId.get(cacheKey) ?? 0;
  const cacheAgeMs = Date.now() - cachedAt;
  return {
    status,
    isFresh: Boolean(status && !force && cacheAgeMs < STATUS_CACHE_TTL_MS),
  };
}

function shouldSkipDueToRetry(cacheKey: string, force: boolean): boolean {
  const retryAfter = retryAfterByRunId.get(cacheKey);
  return Boolean(!force && retryAfter && Date.now() < retryAfter);
}

async function getOrCreateGitStatusRequest(
  cacheKey: string,
  runId: string,
  sessionId: string,
): Promise<GitStatusResponse> {
  const inflight = inflightByRunId.get(cacheKey);
  if (inflight) {
    logClientEvent("git/status", "request-coalesced", { runId });
    return inflight;
  }
  const request = getGitStatus({ runId, sessionId });
  inflightByRunId.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (inflightByRunId.get(cacheKey) === request) inflightByRunId.delete(cacheKey);
  }
}

function recordGitStatusFailure(cacheKey: string, err: unknown): string {
  const message = err instanceof Error ? err.message : "Unknown error";
  retryAfterByRunId.set(cacheKey, Date.now() + RETRY_DELAY_MS);
  return message;
}

function clearGitStatusCache(cacheKey: string): void {
  statusCacheByRunId.delete(cacheKey);
  statusCacheTimestampByRunId.delete(cacheKey);
  retryAfterByRunId.delete(cacheKey);
}

function getGitStatusRequestVersion(cacheKey: string): number {
  return requestVersionByRunId.get(cacheKey) ?? 0;
}

function incrementGitStatusRequestVersion(cacheKey: string): number {
  const nextVersion = getGitStatusRequestVersion(cacheKey) + 1;
  requestVersionByRunId.set(cacheKey, nextVersion);
  return nextVersion;
}

function updateCachedStatus(cacheKey: string, status: GitStatusResponse): void {
  statusCacheByRunId.set(cacheKey, status);
  statusCacheTimestampByRunId.set(cacheKey, Date.now());
  listenersByRunId.get(cacheKey)?.subscribers.forEach(({ apply }) => apply(status));
}

export function _resetGitStatusStateForTests(): void {
  statusCacheByRunId.clear();
  statusCacheTimestampByRunId.clear();
  inflightByRunId.clear();
  requestVersionByRunId.clear();
  retryAfterByRunId.clear();
  for (const group of listenersByRunId.values()) {
    group.disconnect?.();
    window.clearTimeout(group.expiry);
  }
  listenersByRunId.clear();
}
