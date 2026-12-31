import { ownsLinkedChat, workerScope } from "../workflow/workerSelection.js";
import { cloudLinkedChat, type ConversationScope, type LinkedChat, type LinkedChatState } from "@legioncode/sdk";
import { useCloudSessions } from "../workflow/cloudRoster.js";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { HostedSession } from "@repo/platform-protocol";
import type { SpawnedChat } from "./ChatPopup.js";
import { cloudChildren, workerTitle, type CloudHost } from "./cloudDispatch.js";
import { savedWorkerPhase, type WorkerResult } from "./useCloudWorkerEvidence.js";
import { chatAnswerPreview } from "./chatExchange.js";

export type WorkerView = Pick<SpawnedChat, "phase" | "stop"> & {
  state: LinkedChatState; scope?: ConversationScope;
  binding: string; client: CloudHost["client"]; result?: WorkerResult; retry?: () => void;
};

export function workerBinding(session: HostedSession) {
  return JSON.stringify([session.userId, session.workspaceId, session.id, session.threadId,
    session.dispatch?.owner, session.dispatch?.source.kind, session.dispatch?.source.id, session.dispatch?.turnId, session.dispatch?.attemptId,
    session.dispatch?.proposalId, session.dispatch?.worker, session.dispatch?.requestId, session.dispatch?.runId,
    session.activeRunId, session.latestRunId, session.lastTerminalTurnId, session.status,
    session.waitingForInputTurnId, session.lastTerminalTurn?.outcome, session.activityContext?.harness]);
}

type Entry = Pick<SpawnedChat, "id" | "title" | "phase" | "open" | "stop"> & { linked: LinkedChat; location: "Local" | "Cloud"; retry?: () => void; preview?: string; binding?: string; client?: CloudHost["client"] };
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
    const owner = workerScope(scope);
    const registration = { scope, entries: entries.filter(row => ownsLinkedChat(owner, row.linked.binding)) };
    setCurrent(registration);
    return () => setCurrent(last => last === registration ? undefined : last);
  }, [scope]);
  return <RegisterChats.Provider value={register}>
    <Directory.Provider value={current?.scope === scope ? current.entries : empty}>{children}</Directory.Provider>
  </RegisterChats.Provider>;
}

export function useRegisterChats(local: readonly SpawnedChat[], host: CloudHost | undefined,
  sessions?: readonly HostedSession[], views?: ReadonlyMap<string, WorkerView>) {
  const register = useContext(RegisterChats);
  const eligible = useCloudSessions();
  const current = useRef<{ rows: Entry[]; release: () => void } | null>(null);
  useLayoutEffect(() => () => {
    current.current?.release();
    current.current = null;
  }, [register]);
  useLayoutEffect(() => {
    if (!register) return;
    const rows: Entry[] = local.flatMap(({ id, title, phase, open, stop, linked }) =>
      linked?.binding.location === "Local" && linked.binding.id === id
        ? [{ id, title, phase, open, stop, linked, location: "Local" as const }] : []);
    if (host) for (const session of sessions ?? cloudChildren(host)) {
      const allowed = eligible.get(session.id);
      if (!allowed || workerBinding(allowed) !== workerBinding(session)) continue;
      const view = views?.get(session.id);
      if (view && (view.client !== host.client || view.binding !== workerBinding(session))) continue;
      // Recovery can be visible before turn/scope succeeds. Only the
      // matching admitted attempt may contribute a result or command.
      const linked = cloudLinkedChat(eligible, session.id, view);
      if (!linked) continue;
      const result = view?.scope && view.result?.turn === view.scope.turnId ? view.result : undefined;
      const answer = session.status === "completed" && linked.state === "completed" && result &&
        result.turn === session.lastTerminalTurnId ? result.answer : undefined;
      rows.push({ linked, id: session.id, location: "Cloud", title: workerTitle(session),
        preview: chatAnswerPreview(answer),
        binding: workerBinding(session), client: host.client, retry: view?.retry,
        stop: view?.scope && view.stop?.runId === view.scope.runId ? view.stop : undefined,
        phase: view?.phase ?? savedWorkerPhase(session), open: () => host.open(session.id) });
    }
    // Composer edits recreate host, local and handler objects. Publish only
    // changed rows and resolve callbacks against the latest mounted snapshot.
    const previous = current.current;
    if (previous && rows.length === previous.rows.length && rows.every((row, index) => {
      const old = previous.rows[index];
      return old && row.location === old.location && row.id === old.id && row.title === old.title &&
        JSON.stringify(row.linked) === JSON.stringify(old.linked) &&
        row.phase === old.phase && row.preview === old.preview && row.binding === old.binding &&
        row.client === old.client && row.retry === old.retry && row.stop?.runId === old.stop?.runId &&
        (row.location === "Local" || row.stop === old.stop);
    })) {
      previous.rows = rows;
      return;
    }
    previous?.release();
    current.current = null;
    if (!rows.length) return;
    const snapshot: { rows: Entry[]; release: () => void } = { rows, release: () => undefined };
    snapshot.release = register(rows.map((row, index) => ({
      ...row,
      open: () => {
        if (current.current === snapshot) snapshot.rows[index]?.open();
      },
      stop: row.stop && { runId: row.stop.runId, interrupt: async () => {
        const stop = current.current === snapshot && snapshot.rows[index]?.stop;
        if (!stop) throw new Error("Worker is no longer active.");
        await stop.interrupt();
      } },
    })));
    current.current = snapshot;
  }, [register, local, host, sessions, views, eligible]);
}

// An approval can disable the composer. Retain navigation without running
// any of the tray's reporting, dispatch or interrupt handlers.
export function SavedChatDirectory({ host, local }: { host: CloudHost; local: readonly SpawnedChat[] }) {
  useRegisterChats(local, host);
  return null;
}
