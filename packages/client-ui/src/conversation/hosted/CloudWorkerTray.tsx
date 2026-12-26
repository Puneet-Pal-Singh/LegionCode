import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { attention, ChatPopup, ChatRow, type SpawnedChat } from "./ChatPopup.js";
import type { HostedSession } from "@repo/platform-protocol";
import { workerTitle, type CloudHost } from "./cloudDispatch.js";
import { CloudReports } from "./CloudReports.js";
import { useCloudWorkerEvidence, type WorkerResult } from "./useCloudWorkerEvidence.js";

export function ChatTray({ host, sessions, local }: {
  host?: CloudHost; sessions: readonly HostedSession[]; local: readonly SpawnedChat[];
}) {
  const [phases, setPhases] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, WorkerResult | undefined>>({});
  const report = useCallback((worker: string, phase: string, result?: WorkerResult) => {
    setResults(previous => previous[worker] === result ? previous : { ...previous, [worker]: result });
    setPhases(previous => previous[worker] === phase ? previous : { ...previous, [worker]: phase });
  }, []);
  return <>
    {host && sessions.length > 0 && <CloudReports host={host} sessions={sessions} results={results} />}
    <ChatPopup phases={[...local.map(chat => chat.phase), ...sessions.map(chat => phases[chat.id] ?? "Preparing")]}>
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
  // Earlier tool failures stay in the transcript and must not mask a confirmed stop.
  const needsReview = evidence.error || (phase !== "Stopped" && phase !== "Stopping" && evidence.issue);
  const display = !attention.has(phase) && needsReview ? "Needs review" : phase;
  useLayoutEffect(() => report(session.id, display, evidence.result), [session.id, display, report, evidence.result]);
  const refreshed = useRef<string | undefined>(undefined);
  const terminal = evidence.result?.turn;
  useEffect(() => {
    if (!terminal || refreshed.current === terminal || session.lastTerminalTurnId === terminal) return;
    refreshed.current = terminal;
    void host.refresh(session.id).catch(() => { refreshed.current = undefined; });
  }, [host, session.id, session.lastTerminalTurnId, terminal]);
  const stop = evidence.stop;
  return <ChatRow cloud chat={{
    id: session.id, title: workerTitle(session), phase: display, harness: session.activityContext?.harness,
    createdAt: session.createdAt, open: () => host.open(session.id),
    stop: stop ? async () => {
      try { await stop(); }
      finally { evidence.refresh(); void host.refresh(session.id).catch(() => undefined); }
    } : undefined,
  }} />;
}
