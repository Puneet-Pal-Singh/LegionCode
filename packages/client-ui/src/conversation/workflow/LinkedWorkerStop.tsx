import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { HostedSession } from "@repo/platform-protocol";
import type { SpawnedChat } from "../hosted/ChatPopup.js";

type Stop = NonNullable<SpawnedChat["stop"]>;
type Action = { client: AppServerClient; stop: Stop; scope: string };
const Publish = createContext<((key: string, client: AppServerClient, stop: Stop) => () => void) | null>(null);
const Actions = createContext<ReadonlyMap<string, Action>>(new Map());

function binding(session: HostedSession) {
  const { id, userId, workspaceId, threadId, activeRunId, latestRunId, dispatch } = session;
  if (!dispatch || !threadId || !activeRunId || activeRunId !== dispatch.runId ||
      (latestRunId && latestRunId !== activeRunId) || session.archivedAt) return;
  return JSON.stringify([userId, workspaceId, id, threadId, activeRunId, dispatch.requestId]);
}

// Reuse the tray's live, revalidating interrupt. Saved navigation never
// creates a subscription or grants an interruption capability.
export function LinkedWorkerActions({ scope, children }: { scope: string; children: ReactNode }) {
  const [actions, setActions] = useState(new Map<string, Action>());
  const register = useCallback((key: string, client: AppServerClient, stop: Stop) => {
    const action = { scope, client, stop };
    setActions(last => new Map(last).set(key, action));
    return () => setActions(last => {
      if (last.get(key) !== action) return last;
      const next = new Map(last);
      next.delete(key);
      return next;
    });
  }, [scope]);
  const current = new Map([...actions].filter(([, action]) => action.scope === scope));
  return <Publish.Provider value={register}>
    <Actions.Provider value={current}>{children}</Actions.Provider>
  </Publish.Provider>;
}

export function usePublishWorkerStop(client: AppServerClient, session: HostedSession,
  stop: (() => Promise<void>) | null, refresh: () => void) {
  const register = useContext(Publish);
  const key = binding(session);
  const runId = session.activeRunId;
  useLayoutEffect(() => {
    if (!key || !stop || !runId) return;
    return register?.(key, client, { runId, interrupt: async () => {
      try { await stop(); } finally { refresh(); }
    } });
  }, [register, client, key, runId, stop, refresh]);
}

export function LinkedWorkerStop({ title, session, client, local }: {
  title: string; session?: HostedSession; client?: AppServerClient; local?: Stop;
}) {
  const actions = useContext(Actions);
  const key = session && binding(session);
  const action = key ? actions.get(key) : undefined;
  const stop = session ? action && action.client === client ? action.stop : undefined : local;
  return <StopButton key={key ?? local?.runId} title={title} stop={stop} />;
}

function StopButton({ title, stop }: { title: string; stop?: Stop }) {
  const [state, setState] = useState<"idle" | "pending" | "error">("idle");
  const busy = useRef(false);
  const [deadline, setDeadline] = useState(0);
  useLayoutEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(() => setDeadline(0), Math.max(0, deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [deadline]);
  if (!stop && state === "idle") return null;
  if (!stop && state === "error") return <span role="alert">Stop unconfirmed</span>;
  return <button type="button" disabled={state === "pending"} onBlur={() => setDeadline(0)}
    aria-label={(deadline ? "Confirm stop " : "Stop ") + title}
    className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50"
    onClick={() => {
      if (busy.current || !stop) return;
      if (performance.now() >= deadline) return setDeadline(performance.now() + 3500);
      setDeadline(0);
      busy.current = true;
      setState("pending");
      void stop.interrupt().then(() => {
        busy.current = false;
        setState("idle");
      }, () => { busy.current = false; setState("error"); });
    }}>
    {deadline ? "Confirm stop" : state === "pending" ? "Stopping…" : state === "error" ? "Stop unconfirmed · Retry" : "Stop"}
  </button>;
}
