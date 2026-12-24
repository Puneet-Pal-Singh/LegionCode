import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, Cloud, LoaderCircle, Pause, Square } from "lucide-react";
import type { HostedSession } from "@repo/platform-protocol";
import type { CloudHost } from "./cloudDispatch.js";
import { ChatLink } from "../chat-message/ChatLink.js";
import { WorkerBrowser } from "./WorkerBrowser.js";
import { CloudWorkerDelivery } from "./CloudWorkerDelivery.js";
import { CloudWorkerFollowup } from "./CloudWorkerFollowup.js";
import { CloudReports } from "./CloudReports.js";
import { useCloudWorkerEvidence, type WorkerResult } from "./useCloudWorkerEvidence.js";

const button = "rounded-full border border-white/15 px-3 py-1 text-xs hover:bg-white/10 disabled:opacity-50";
const attention = new Set(["Awaiting assignment", "Waiting for approval", "Waiting for input", "Recovery required", "Failed", "Unavailable", "Needs review"]);
const active = new Set(["Preparing", "Queued", "Working", "Stopping", "Retry scheduled"]);

function Status({ phase }: { phase: string }) {
  if (attention.has(phase)) return <CircleAlert size={14} className="text-amber-300" aria-hidden="true" />;
  if (active.has(phase)) return <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />;
  if (phase === "Paused") return <Pause size={13} aria-hidden="true" />;
  if (phase === "Stopped") return <Square size={12} aria-hidden="true" />;
  return phase === "Completed" ? <Check size={14} aria-hidden="true" /> : null;
}

function summary(phases: string[]) {
  const counts = new Map<string, number>();
  for (const phase of phases) counts.set(phase, (counts.get(phase) ?? 0) + 1);
  const priority = (phase: string) => attention.has(phase) ? 0 : active.has(phase) ? 1 : phase === "Completed" ? 3 : 2;
  const labels = [...counts.keys()].sort((a, b) => priority(a) - priority(b));
  const first = labels[0] ?? "Preparing";
  return {
    phase: first,
    text: labels.length < 2 ? first : labels.map(label => counts.get(label) + " " + label.toLowerCase()).join(" · "),
  };
}

function workerTitle(session: HostedSession) {
  const fallback = "Worker " + session.dispatch?.worker;
  return session.titleSource === "preview" ? fallback : session.title || fallback;
}

function WorkerLink({ session, host }: { session: HostedSession; host: CloudHost }) {
  return <ChatLink icon={Cloud} chat={{
    title: workerTitle(session),
    detail: [session.repository, session.dispatch?.destination.branch].filter(Boolean).join(" · "),
    open: () => host.open(session.id),
  }} />;
}

export function CloudWorkerTray({ host, sessions }: { host: CloudHost; sessions: readonly HostedSession[] }) {
  const [open, setOpen] = useState(false);
  const [phases, setPhases] = useState<Record<string, string>>({});
  const id = useId();
  const [results, setResults] = useState<Record<string, WorkerResult | undefined>>({});
  const report = useCallback((worker: string, phase: string, result?: WorkerResult) => {
    setResults(previous => previous[worker] === result ? previous : { ...previous, [worker]: result });
    setPhases(previous => previous[worker] === phase ? previous : { ...previous, [worker]: phase });
  }, []);
  const status = summary(sessions.map(session => phases[session.id] ?? "Preparing"));
  const inline = !open && sessions.length <= 2;
  return <section aria-label="Cloud workers" className="mx-2 mb-1 min-w-0 text-left text-sm text-zinc-300">
    <div className="flex min-w-0 items-center gap-2 px-2.5">
      {inline && <div className="flex min-w-0 flex-1 items-center gap-3">
        {sessions.map(session => <WorkerLink key={session.id} host={host} session={session} />)}
      </div>}
      <button type="button" aria-label={open ? "Hide Cloud workers" : "Show Cloud workers"} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className={`flex min-h-9 min-w-0 items-center gap-2 py-1.5 hover:text-white ${inline ? "max-w-[42%]" : "w-full"}`}>
        {!inline && <>
          <Cloud size={16} className="shrink-0" aria-hidden="true" />
          <span className="shrink-0 font-medium">{sessions.length} Cloud {sessions.length === 1 ? "worker" : "workers"}</span>
        </>}
        <span role="status" className="ml-auto flex min-w-0 items-center gap-1.5 text-[length:var(--lc-text-meta)] text-zinc-400 [&>svg]:shrink-0">
          <Status phase={status.phase} /><span className="truncate">{status.text}</span>
        </span>
        <ChevronDown size={14} aria-hidden="true" className={open ? "shrink-0 rotate-180" : "shrink-0"} />
      </button>
    </div>
    <CloudReports host={host} sessions={sessions} results={results} />
    {/* Keep the lifecycle monitors and unsent follow-ups mounted when the tray is closed. */}
    <div id={id} hidden={!open} className="ml-4 max-h-[30dvh] overflow-y-auto overscroll-contain border-l border-white/10 pr-1 pl-2">
      {sessions.map(session => <WorkerCard key={session.id} host={host} session={session} report={report} />)}
    </div>
  </section>;
}

function WorkerCard({ host, session, report }: {
  host: CloudHost; session: HostedSession; report: (worker: string, phase: string, result?: WorkerResult) => void;
}) {
  const evidence = useCloudWorkerEvidence(host.client, session);
  const [show, setExpanded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState("");
  const phase = stopping ? "Stopping" : evidence.phase;
  const display = !attention.has(phase) && (notice || evidence.error || evidence.issue) ? "Needs review" : phase;
  useLayoutEffect(() => report(session.id, display, evidence.result), [session.id, display, report, evidence.result]);
  const refreshed = useRef<string | undefined>(undefined);
  const terminal = evidence.result?.turn;
  useEffect(() => {
    if (!terminal || refreshed.current === terminal || session.lastTerminalTurnId === terminal) return;
    refreshed.current = terminal;
    void host.refresh(session.id).catch(() => { refreshed.current = undefined; });
  }, [host, session.id, session.lastTerminalTurnId, terminal]);
  const stop = async () => {
    if (!evidence.stop || stopping) return;
    setStopping(true);
    setNotice("");
    try { await evidence.stop(); }
    catch { setNotice("Stop unconfirmed. Check this worker before retrying."); }
    finally { setStopping(false); evidence.refresh(); void host.refresh(session.id); }
  };
  return <section className="py-1" aria-label={workerTitle(session)}>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <WorkerLink session={session} host={host} />
      <button type="button" aria-expanded={show} onClick={() => setExpanded(!show)}
        aria-label={workerTitle(session) + " details · " + display}
        className="ml-auto flex min-h-8 items-center gap-1.5 text-xs text-zinc-400 hover:text-white">
        <Status phase={display} />{display}
        <ChevronDown size={14} aria-hidden="true" className={show ? "rotate-180" : undefined} />
      </button>
      {phase === "Waiting for approval" && <button type="button" className={button}
        onClick={() => host.open(session.id)}>Review request</button>}
      {evidence.stop && <button type="button" className={button} disabled={stopping} onClick={() => void stop()}>Stop</button>}
    </div>
    {show && <div className="space-y-2 py-2 pl-7 text-xs text-zinc-300 [overflow-wrap:anywhere]">
      <p>{session.repository} · {session.dispatch?.destination.branch} · {session.activityContext?.environmentName ??
        (session.dispatch?.destination.snapshotId ? "Saved environment" : "Fresh checkout")}</p>
      <p>{evidence.latest}</p>
      {evidence.result?.answer && <p className="max-h-40 overflow-auto whitespace-pre-wrap text-sm">{evidence.result.answer}</p>}
      {evidence.command && evidence.command !== evidence.latest && <p>{evidence.command}</p>}
      {evidence.issue && <p className="text-amber-200">Review activity · {evidence.issue}</p>}
      {!!evidence.browser.length && <WorkerBrowser key={session.activeRunId ?? "finished"} host={host}
        session={session} history={evidence.browser} />}
      {(notice || evidence.error) && <p role="alert" className="text-amber-200">{notice || evidence.error}</p>}
      <details><summary className="cursor-pointer">Activity · {new Date(evidence.updatedAt || session.updatedAt).toLocaleTimeString()}</summary>
        <ol>{evidence.history.map((line, i) => <li key={i}>{line}</li>)}</ol>
        <button type="button" className={button} onClick={() => { evidence.refresh(); void host.refresh(session.id); }}>Refresh</button>
      </details>
      <CloudWorkerDelivery host={host} session={session} />
    </div>}
    <div hidden={!show} className="pl-7"><CloudWorkerFollowup host={host} session={session} /></div>
  </section>;
}
