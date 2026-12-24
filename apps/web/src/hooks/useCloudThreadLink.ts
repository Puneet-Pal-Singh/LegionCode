import { useEffect, useState } from "react";
import { HostedSessionParamsSchema, ThreadIdSchema } from "@repo/platform-protocol";
import { isSessionPersistenceReady } from "../lib/session-persistence";
import type { AgentSession } from "../types/session";
import type { SessionHydrationStatus } from "./useSessionManager";

const returnKey = "legioncode.cloudThread.signIn";

function requestedTarget(url: URL) {
  const values = url.searchParams.getAll("cloudThread");
  if (!values.length && url.hash.startsWith("#chat=")) {
    values.push(...new URLSearchParams(url.hash.slice(1)).getAll("chat"));
  }
  if (!values.length) return null;
  const id = values.length === 1 ? values[0] : undefined;
  return HostedSessionParamsSchema.shape.sessionId.safeParse(id).data ??
    ThreadIdSchema.safeParse(id).data ?? "";
}

// OAuth returns to the app root. Keep only a validated navigation hint in
// this tab until the redirect, never a return URL or an access decision.
export function rememberCloudThreadForSignIn() {
  try {
    const target = requestedTarget(new URL(location.href));
    if (target) sessionStorage.setItem(returnKey, `${Date.now()}:${target}`);
    else sessionStorage.removeItem(returnKey);
  } catch {
    // Storage may be disabled. Sign-in must still work.
  }
}

export function restoreCloudThreadAfterSignIn() {
  try {
    const saved = sessionStorage.getItem(returnKey);
    if (!saved) return;
    sessionStorage.removeItem(returnKey);
    const [timestamp, target] = saved.split(":");
    const age = Date.now() - Number(timestamp);
    if (!target || !Number.isFinite(age) || age < 0 || age > 10 * 60_000) return;
    const url = new URL(location.href);
    if (requestedTarget(url) !== null) return;
    url.searchParams.set("cloudThread", target);
    if (requestedTarget(url)) history.replaceState(history.state, "", url);
  } catch {
    // A blocked tab cache must not prevent startup.
  }
}

export function useCloudThreadLink(
  accountId: string | undefined,
  status: SessionHydrationStatus,
  sessions: readonly AgentSession[],
  select: (sessionId: string) => void,
) {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!accountId || (status !== "ready" && status !== "failed")) return;
    const openLink = () => {
      const url = new URL(location.href);
      const target = requestedTarget(url);
      if (target === null) return;
      url.searchParams.delete("cloudThread");
      if (url.hash.startsWith("#chat=")) url.hash = "";
      history.replaceState(history.state, "", url);
      const match = status === "ready" && target && sessions.find(session =>
        !session.archivedAt && isSessionPersistenceReady(session.persistenceStatus) &&
        (session.id === target || session.threadId === target));
      setMissing(!match);
      if (match) select(match.id);
    };
    const navigation = "navigation" in window && window.navigation instanceof EventTarget ? window.navigation : null;
    openLink();
    navigation?.addEventListener("currententrychange", openLink);
    window.addEventListener("popstate", openLink);
    window.addEventListener("hashchange", openLink);
    window.addEventListener("pageshow", openLink);
    return () => {
      navigation?.removeEventListener("currententrychange", openLink);
      window.removeEventListener("popstate", openLink);
      window.removeEventListener("hashchange", openLink);
      window.removeEventListener("pageshow", openLink);
    };
  }, [accountId, status, sessions, select]);
  return [missing, setMissing] as const;
}
