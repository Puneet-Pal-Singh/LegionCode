import { useEffect, useRef } from "react";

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
        await refresh(reason);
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
  }, [enabled, active, pollMs, refresh]);
}
