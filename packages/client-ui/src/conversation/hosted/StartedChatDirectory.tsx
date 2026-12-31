import { useCloudSessions } from "../workflow/cloudRoster.js";
import { createContext, useCallback, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { HostedSession } from "@repo/platform-protocol";
import type { SpawnedChat } from "./ChatPopup.js";
import { cloudChildren, workerTitle, type CloudHost } from "./cloudDispatch.js";
import { savedWorkerPhase, type WorkerResult } from "./useCloudWorkerEvidence.js";
import { chatAnswerPreview } from "./chatExchange.js";

export type WorkerView = Pick<SpawnedChat, "phase" | "stop"> & {
  binding: string; client: CloudHost["client"]; result?: WorkerResult;
};

export function workerBinding(session: HostedSession) {
  return JSON.stringify([session.userId, session.workspaceId, session.id, session.threadId,
    session.dispatch?.requestId, session.dispatch?.runId, session.activeRunId, session.latestRunId]);
}

type Entry = Pick<SpawnedChat, "id" | "title" | "phase" | "open" | "stop"> & { location: "Local" | "Cloud"; preview?: string; binding?: string; client?: CloudHost["client"] };
type Register = (entries: Entry[]) => () => void;
const RegisterChats = createContext<Register | null>(null);
const empty: readonly Entry[] = [];
const Directory = createContext(empty);
export const useStartedChats = () => useContext(Directory);

// The composer owns the live subscriptions. Share its scoped rows with the
// summary without opening another stream or retaining a previous workspace.
export function StartedChatDirectory({ scope, children }: { scope: string; children: ReactNode }) {
  const [current, setCurrent] = useState<{ scope: string; entries: Entry[] }>();
  const register = useCallback<Register>(entries => {
    setCurrent({ scope, entries });
    return () => setCurrent(last => last?.entries === entries ? undefined : last);
  }, [scope]);
  return <RegisterChats.Provider value={register}>
    <Directory.Provider value={current?.scope === scope ? current.entries : empty}>{children}</Directory.Provider>
  </RegisterChats.Provider>;
}

export function useRegisterChats(local: readonly SpawnedChat[], host: CloudHost | undefined,
  sessions?: readonly HostedSession[], views?: ReadonlyMap<string, WorkerView>) {
  const register = useContext(RegisterChats);
  const eligible = useCloudSessions();
  useLayoutEffect(() => {
    if (!register) return;
    const rows: Entry[] = local.map(({ id, title, phase, open, stop }) => ({ id, title, phase, open, stop, location: "Local" }));
    if (host) for (const session of sessions ?? cloudChildren(host)) {
      if (!session.dispatch || eligible.get(session.id)?.dispatch?.requestId !== session.dispatch.requestId) continue;
      const view = views?.get(session.id);
      const result = view?.result;
      const answer = session.status === "completed" && result?.outcome === "Completed" &&
        result.turn === session.lastTerminalTurnId ? result.answer : undefined;
      rows.push({ id: session.id, location: "Cloud", title: workerTitle(session),
        preview: chatAnswerPreview(answer),
        binding: workerBinding(session), client: host.client, stop: view?.stop,
        phase: view?.phase ?? savedWorkerPhase(session), open: () => host.open(session.id) });
    }
    return register(rows);
  }, [register, local, host, sessions, views, eligible]);
}

// An approval can disable the composer. Retain navigation without running
// any of the tray's reporting, dispatch or interrupt handlers.
export function SavedChatDirectory({ host, local }: { host: CloudHost; local: readonly SpawnedChat[] }) {
  useRegisterChats(local, host);
  return null;
}
