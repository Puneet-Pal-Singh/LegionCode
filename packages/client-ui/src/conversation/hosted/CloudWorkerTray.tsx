import { savedCloudState } from "@legioncode/sdk";
import { useCloudSessions } from "../workflow/cloudRoster.js";
import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChatPopup, ChatRow, type SpawnedChat } from "./ChatPopup.js";
import { isCloudExploreRun, type HostedSession } from "@repo/platform-protocol";
import { workerTitle, type CloudHost } from "./cloudDispatch.js";
import { CloudReports } from "./CloudReports.js";
import { useRegisterChats, workerBinding, type WorkerView } from "./StartedChatDirectory.js";
import { useCloudWorkerEvidence, type WorkerResult } from "./useCloudWorkerEvidence.js";

export function ChatTray({ host, sessions: candidates, local }: {
  host?: CloudHost; sessions: readonly HostedSession[]; local: readonly SpawnedChat[];
}) {
  const eligible = useCloudSessions();
  const sessions = useMemo(() => candidates.filter(session => {
    const row = eligible.get(session.id);
    return host && row && row.userId === host.owner && row.workspaceId === host.workspaceId &&
      workerBinding(row) === workerBinding(session);
  }), [eligible, candidates, host]);
  const [views, setViews] = useState(new Map<string, WorkerView>());
  const report = useCallback((id: string, view: WorkerView) => {
    setViews(previous => new Map(previous).set(id, view));
    return () => setViews(previous => {
      if (previous.get(id) !== view) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
  }, []);
  const current = useMemo(() => {
    const rows = new Map<string, WorkerView>();
    const results: Record<string, WorkerResult | undefined> = {};
    for (const session of sessions) {
      const view = views.get(session.id);
      if (!view || view.client !== host?.client || view.binding !== workerBinding(session)) continue;
      rows.set(session.id, view);
      results[session.id] = view.result;
    }
    return { rows, results };
  }, [views, sessions, host?.client]);
  useRegisterChats(local, host, sessions, current.rows);
  return <>
    {host && sessions.length > 0 && <CloudReports host={host} sessions={sessions} results={current.results} />}
    <ChatPopup states={[...local.map(chat => chat.linked?.state ?? "unknown"),
      ...sessions.map(chat => current.rows.get(chat.id)?.state ?? savedCloudState(chat))]}>
      {local.map(chat => <ChatRow key={chat.id} chat={chat} />)}
      {host && sessions.map(session => <WorkerCard key={session.id} host={host} session={session} report={report} />)}
    </ChatPopup>
  </>;
}

function WorkerCard({ host, session, report }: {
  host: CloudHost; session: HostedSession; report: (id: string, view: WorkerView) => () => void;
}) {
  const evidence = useCloudWorkerEvidence(host.client, session);
  const { phase, state, scope } = evidence;
  // A failed tool call does not end the run or remove its Stop action.
  const display = state === "completed" && evidence.result && evidence.issue ? "Needs review" : phase;
  const { id, activeRunId } = session;
  const { stop, result, retry } = evidence;
  const binding = workerBinding(session);
  const hostRef = useRef(host);
  useLayoutEffect(() => { hostRef.current = host; }, [host]);
  const action = useMemo(() => {
    if (!stop || !scope?.runAttemptId || !activeRunId || activeRunId !== session.dispatch?.runId ||
        scope.runId !== activeRunId || scope.sessionId !== id || scope.threadId !== session.threadId ||
        scope.workspaceId !== session.workspaceId) return;
    let pending: Promise<void> | undefined;
    async function interrupt(command: NonNullable<typeof stop>) {
      const owner = hostRef.current;
      try { await command(); }
      finally {
        void owner.refresh(id).catch(() => undefined);
      }
    }
    // Share only the in-flight command. A rejected receipt must not be
    // reused when the user explicitly confirms another Stop.
    return { runId: activeRunId, interrupt: () =>
      pending ??= interrupt(stop).finally(() => { pending = undefined; }) };
  }, [id, activeRunId, session.dispatch?.runId, session.threadId, session.workspaceId, scope, stop]);
  useLayoutEffect(() => report(id, { binding, client: host.client, state, scope, phase: display, result, retry, stop: action }),
    [report, id, binding, host.client, state, scope, display, result, retry, action]);
  const refreshed = useRef<string | undefined>(undefined);
  const terminal = evidence.result?.turn;
  useEffect(() => {
    if (!terminal || refreshed.current === terminal || session.lastTerminalTurnId === terminal) return;
    refreshed.current = terminal;
    void hostRef.current.refresh(session.id).catch(() => { refreshed.current = undefined; });
  }, [session.id, session.lastTerminalTurnId, terminal]);
  const run = session.activeRunId ?? session.latestRunId ?? session.dispatch?.runId;
  const explore = run && run === session.dispatch?.runId && isCloudExploreRun(run);
  return <ChatRow cloud chat={{
    id: session.id, title: workerTitle(session), state, role: explore ? "explore" : undefined, phase: display, harness: session.activityContext?.harness,
    createdAt: session.createdAt, open: () => host.open(session.id),
    stop: action,
  }} />;
}
