import { useCloudSessions } from "../workflow/cloudRoster.js";
import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChatPopup, ChatRow, type SpawnedChat } from "./ChatPopup.js";
import { isCloudExploreRun, type HostedSession } from "@repo/platform-protocol";
import { workerTitle, type CloudHost } from "./cloudDispatch.js";
import { CloudReports } from "./CloudReports.js";
import { useRegisterChats } from "./StartedChatDirectory.js";
import { savedWorkerPhase, useCloudWorkerEvidence, type WorkerResult } from "./useCloudWorkerEvidence.js";

export function ChatTray({ host, sessions: candidates, local }: {
  host?: CloudHost; sessions: readonly HostedSession[]; local: readonly SpawnedChat[];
}) {
  const eligible = useCloudSessions();
  const sessions = useMemo(() => candidates.filter(session => {
    const row = eligible.get(session.id);
    return host && row && row.userId === host.owner && row.workspaceId === host.workspaceId &&
      row.dispatch?.requestId === session.dispatch?.requestId && row.activeRunId === session.activeRunId &&
      row.latestRunId === session.latestRunId && row.threadId === session.threadId;
  }), [eligible, candidates, host]);
  const [phases, setPhases] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, WorkerResult | undefined>>({});
  useRegisterChats(local, host, sessions, phases, results);
  const report = useCallback((worker: string, phase: string, result?: WorkerResult) => {
    setResults(previous => previous[worker] === result ? previous : { ...previous, [worker]: result });
    setPhases(previous => previous[worker] === phase ? previous : { ...previous, [worker]: phase });
  }, []);
  return <>
    {host && sessions.length > 0 && <CloudReports host={host} sessions={sessions} results={results} />}
    <ChatPopup phases={[...local.map(chat => chat.phase), ...sessions.map(chat => phases[chat.id] ?? savedWorkerPhase(chat))]}>
      {local.map(chat => <ChatRow key={chat.id} chat={chat} />)}
      {host && sessions.map(session => <WorkerCard key={session.id} host={host} session={session} report={report} />)}
    </ChatPopup>
  </>;
}

function WorkerCard({ host, session, report }: {
  host: CloudHost; session: HostedSession; report: (worker: string, phase: string, result?: WorkerResult) => void;
}) {
  const evidence = useCloudWorkerEvidence(host.client, session);
  const phase = evidence.phase;
  // A failed tool call does not end the run or remove its Stop action.
  const display = phase === "Completed" && (evidence.error || evidence.issue) ? "Needs review" : phase;
  useLayoutEffect(() => report(session.id, display, evidence.result), [session.id, display, report, evidence.result]);
  const refreshed = useRef<string | undefined>(undefined);
  const terminal = evidence.result?.turn;
  useEffect(() => {
    if (!terminal || refreshed.current === terminal || session.lastTerminalTurnId === terminal) return;
    refreshed.current = terminal;
    void host.refresh(session.id).catch(() => { refreshed.current = undefined; });
  }, [host, session.id, session.lastTerminalTurnId, terminal]);
  const stop = evidence.stop;
  const run = session.activeRunId ?? session.latestRunId ?? session.dispatch?.runId;
  const explore = run && run === session.dispatch?.runId && isCloudExploreRun(run);
  return <ChatRow cloud chat={{
    id: session.id, title: workerTitle(session), role: explore ? "explore" : undefined, phase: display, harness: session.activityContext?.harness,
    createdAt: session.createdAt, open: () => host.open(session.id),
    stop: stop && session.activeRunId ? {
      runId: session.activeRunId,
      interrupt: async () => {
        try { await stop(); }
        finally { evidence.refresh(); void host.refresh(session.id).catch(() => undefined); }
      },
    } : undefined,
  }} />;
}
