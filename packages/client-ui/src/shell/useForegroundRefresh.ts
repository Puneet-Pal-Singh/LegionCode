import { useEffect, useRef } from "react";

/** An idle client still needs to discover chats started on the other device. */
export function cloudSessionPollMs(sessions: readonly { status?: string | null }[]): number {
  const working = sessions.some(({ status }) => status === "running" || status === "waiting_for_approval");
  return working ? 2_000 : 5_000;
}

interface ForegroundRefreshOptions {
  enabled: boolean;
  active?: boolean;
  pollMs?: number;
  /** The owner handles errors and rejects stale responses against its current scope. */
  refresh: (reason: "resume" | "poll") => Promise<void>;
}

/** Initial hydration belongs to the owner. Refresh on return, even for idle lists. */
export function useForegroundRefresh({
  enabled, active = true, pollMs, refresh,
}: ForegroundRefreshOptions): void {
  const wasActive = useRef(active);
  const latestRefresh = useRef(refresh);
  useEffect(() => { latestRefresh.current = refresh; }, [refresh]);
  useEffect(() => {
    const resumed = active && !wasActive.current;
    wasActive.current = active;
    if (!enabled || !active) return;

    let disposed = false;
    let reading = false;
    let timer: number | undefined;
    const schedule = () => {
      if (!disposed && !document.hidden && pollMs !== undefined) {
        timer = window.setTimeout(() => void run("poll"), pollMs);
      }
    };
    const run = async (reason: "resume" | "poll") => {
      window.clearTimeout(timer);
      if (disposed || document.hidden || reading) return;
      reading = true;
      try {
        await latestRefresh.current(reason);
      } finally {
        reading = false;
        schedule();
      }
    };
    const resume = () => void run("resume");
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    if (resumed) resume();
    else schedule();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, active, pollMs]);
}
