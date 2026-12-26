import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { attention, ChatPopup, ChatRow, type SpawnedChat } from "./ChatPopup.js";
import type { HostedSession } from "@repo/platform-protocol";
import { workerTitle, type CloudHost } from "./cloudDispatch.js";
import { WorkerBrowser } from "./WorkerBrowser.js";
import { CloudWorkerDelivery } from "./CloudWorkerDelivery.js";
import { CloudWorkerFollowup } from "./CloudWorkerFollowup.js";
import { CloudReports } from "./CloudReports.js";
import { useCloudWorkerEvidence, type WorkerResult } from "./useCloudWorkerEvidence.js";

const button = "rounded-full border border-white/15 px-3 py-1 text-xs hover:bg-white/10 disabled:opacity-50";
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
  const [show, setExpanded] = useState(false);
  const phase = evidence.phase;
  const display = !attention.has(phase) && (evidence.error || evidence.issue) ? "Needs review" : phase;
  useLayoutEffect(() => report(session.id, display, evidence.result), [session.id, display, report, evidence.result]);
  const refreshed = useRef<string | undefined>(undefined);
  const terminal = evidence.result?.turn;
  useEffect(() => {
    if (!terminal || refreshed.current === terminal || session.lastTerminalTurnId === terminal) return;
    refreshed.current = terminal;
    void host.refresh(session.id).catch(() => { refreshed.current = undefined; });
  }, [host, session.id, session.lastTerminalTurnId, terminal]);
  const stop = evidence.stop;
  return <section aria-label={workerTitle(session)}>
    <ChatRow cloud chat={{
      id: session.id, title: workerTitle(session), phase: display, harness: session.activityContext?.harness,
      createdAt: session.createdAt, open: () => host.open(session.id),
      stop: stop ? async () => {
        try { await stop(); }
        finally { evidence.refresh(); void host.refresh(session.id).catch(() => undefined); }
      } : undefined,
    }}>
      {display !== "Completed" && <button type="button" aria-expanded={show} onClick={() => setExpanded(!show)}
        aria-label={workerTitle(session) + " details · " + display}
        className="grid size-7 shrink-0 place-items-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-white">
        <ChevronDown size={14} aria-hidden className={show ? "rotate-180" : undefined} />
      </button>}
    </ChatRow>
    {display !== "Completed" && show && <div className="space-y-2 py-2 pl-7 text-xs text-zinc-300 [overflow-wrap:anywhere]">
      {phase === "Waiting for approval" && <button type="button" className={button}
        onClick={() => host.open(session.id)}>Review request</button>}
      {phase === "Awaiting assignment" && <p>Open the chat to verify delivery or recover the assignment.</p>}
      {evidence.issue && <p className="text-amber-200">{evidence.issue}</p>}
      {!!evidence.browser.length && <WorkerBrowser key={session.activeRunId ?? "finished"} host={host}
        session={session} history={evidence.browser} />}
      {evidence.error && <p role="alert" className="text-amber-200">{evidence.error}</p>}
      {evidence.error && <button type="button" className={button}
        onClick={() => { evidence.refresh(); void host.refresh(session.id); }}>Refresh</button>}
      <CloudWorkerDelivery host={host} session={session} />
    </div>}
    {display !== "Completed" && <div hidden={!show} className="pl-7"><CloudWorkerFollowup host={host} session={session} /></div>}
  </section>;
}
