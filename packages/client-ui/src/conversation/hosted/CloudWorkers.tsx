import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Cloud, ArrowUpRight, ChevronDown } from "lucide-react";
import { cloudDestination } from "@legioncode/sdk";
import type { HostedSession, HostedWorkspaceConfiguration } from "@repo/platform-protocol";
import { cloudRequest, launchWorker, planWorkers, type CloudHost, type CloudJob, type Proposal } from "./cloudDispatch.js";
import { WorkerBrowser } from "./WorkerBrowser.js";
import { CloudWorkerDelivery } from "./CloudWorkerDelivery.js";
import { CloudWorkerFollowup } from "./CloudWorkerFollowup.js";
import { useCloudWorkerEvidence } from "./useCloudWorkerEvidence.js";

export const CloudWorkerHost = createContext<CloudHost | null>(null);
const box = "mb-2 rounded-2xl border border-white/10 bg-zinc-900 p-3 text-left text-sm text-zinc-100";
const button = "rounded-full border border-white/15 px-3 py-1 text-xs hover:bg-white/10 disabled:opacity-50";
type Review = { key: string; original: string; count: 1 | 2; assignments?: string[]; proposal?: Proposal };

export function useCloudWorkers(input: string, write: (text: string) => void, binding?: CloudHost | null) {
  const context = useContext(CloudWorkerHost);
  const host = binding === undefined ? context : binding;
  const [review, setReview] = useState<Review>();
  const key = JSON.stringify([host?.owner, host?.source, host?.workspaceId]);
  const latest = useRef(input);
  latest.current = input;
  const begin = (count: 1 | 2) => setReview({ key, count, original: input });
  const count = cloudRequest(input);
  if (!host) return {};
  const children = host.sessions.filter(s => !s.archivedAt && s.userId === host.owner &&
    s.dispatch?.owner === host.owner && s.dispatch.source.kind === host.source.kind &&
    s.dispatch.source.id === host.source.id);
  const current = review?.key === key ? review : undefined;
  return {
    command: { name: "cloud", description: "Review a new Cloud worker assignment", run: () => begin(1) },
    review: count ? () => begin(count) : undefined,
    panel: current || children.length ? <div key={key} className="max-h-[42dvh] overflow-y-auto overscroll-contain">
      {current && <DispatchReview host={host} review={current} close={() => setReview(undefined)}
        accepted={() => {
          if (latest.current === current.original) write("");
          setReview(undefined);
        }} />}
      {children.map(child => <WorkerCard key={child.id} host={host} session={child} />)}
    </div> : null,
  };
}

export function DispatchReview({ host, review, close, accepted, canSend }: {
  host: CloudHost; review: Review; close: (accepted: string[], uncertain: string[]) => void; accepted: (ids: string[]) => void; canSend?: () => boolean;
}) {
  const [project, setProject] = useState<HostedWorkspaceConfiguration>();
  const [tasks, setTasks] = useState(() => review.assignments ?? [
    review.original.replace(/^\/cloud\s*/iu, "").trim(),
    ...(review.count === 2 ? [""] : []),
  ]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<CloudJob[]>();
  const launched = useRef(new Set<string>());
  const locked = useRef(false);
  const mounted = useRef(false);
  const { client, workspaceId } = host;
  useEffect(() => {
    mounted.current = true;
    let stale = false;
    if (workspaceId) void client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true })
      .then(result => {
        if (stale) return;
        if (result.workspaceId !== workspaceId) throw new Error("Cloud project changed.");
        if (result.checkoutAuthority === null) {
          setError("Cloud authorization is unavailable. Reopen this review after reconnecting.");
          return;
        }
        cloudDestination(result);
        setProject(result);
      }).catch(() => { if (!stale) setError("Check GitHub access and publish a Cloud environment or select a fresh checkout."); });
    return () => { stale = true; mounted.current = false; };
  }, [client, workspaceId]);
  const target = project && cloudDestination(project);
  const environment = project?.catalog?.environments.find(entry => entry.id === target?.environmentId);
  const send = async () => {
    if (!project || locked.current || (canSend && !canSend())) return;
    locked.current = true;
    setSending(true);
    setError("");
    try {
      const jobs = pending ?? planWorkers(host, project, tasks, review.proposal);
      setPending(jobs);
      const results = await Promise.allSettled(jobs.map(async job => {
        try {
          const id = await launchWorker(host, job, () => mounted.current && (!canSend || canSend()));
          launched.current.add(id);
          return id;
        } finally {
          if (mounted.current) await host.refresh(job.sessionId).catch(() => undefined);
        }
      }));
      if (!mounted.current) return;
      const failed = jobs.filter((_, i) => results[i]?.status === "rejected");
      if (!failed.length) return accepted([...launched.current]);
      setPending(failed);
      const first = results.find(result => result.status === "rejected");
      setError("Worker " + failed.map(job => job.dispatch.worker).join(", ") + " · " +
        (first?.reason instanceof Error ? first.reason.message : "Check the original request before retrying."));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not prepare this request.");
    } finally {
      locked.current = false;
      if (mounted.current) setSending(false);
    }
  };
  return <section className={box} aria-label="Review Cloud work">
    <div className="flex items-center gap-2 font-medium"><Cloud size={16}/> Delegate to LegionCode Cloud</div>
    {!workspaceId ? <p className="my-2">Link this project to a Cloud repository to continue.</p> :
      project ? <p className="my-2 break-words text-xs text-zinc-300">{project.repository.fullName} · {project.selectedBranch} · {environment?.published?.name ?? "Fresh checkout"}
        <span className="block">{target?.authority === "signed" ? "Commands subject to approval" :
          "Repository access only. Builds and shell commands are unavailable."}</span>
        {environment?.snapshot?.repositories.map(repo => <span key={repo.id} className="block">{repo.owner}/{repo.name} · {repo.commit.slice(0, 10)}</span>)}</p> :
        !error && <p role="status">Checking destination…</p>}
    {workspaceId && tasks.map((task, index) => <label key={index} className="my-2 block text-xs">
      Assignment {index + 1}
      <textarea className="mt-1 w-full rounded-lg border border-white/15 bg-transparent p-2 text-sm"
        rows={2} value={task} disabled={!!pending || sending}
        placeholder="State the scope and how to verify it"
        onChange={event => setTasks(tasks.map((text, i) => i === index ? event.target.value : text))} />
    </label>)}
    <p className="text-xs text-zinc-400">Each worker receives its assignment in a separate checkout with approval required. Local files and chat history stay here. Remove any secrets before sending.</p>
    {error && <p role="alert" className="mt-2 text-xs text-amber-200">{error}</p>}
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      {!pending && workspaceId && <button type="button" className={button}
        onClick={() => setTasks(tasks.length === 1 ? [...tasks, ""] : tasks.slice(0, 1))}>
        {tasks.length === 1 ? "Add worker" : "Remove second worker"}</button>}
      <button type="button" disabled={sending} className={button} onClick={() => close([...launched.current], pending?.map(job => job.sessionId) ?? [])}>{pending ? "Dismiss" : "Cancel"}</button>
      {!workspaceId && host.chooseProject ? <button type="button" className={button} onClick={host.chooseProject}>Choose project</button> :
        <button type="button" className={button} disabled={!project || tasks.some(t => !t.trim()) || sending}
          onClick={() => void send()}>{sending ? "Confirming submission…" : pending ? "Recheck original request" : "Start in Cloud"}</button>}
    </div>
  </section>;
}

function WorkerCard({ host, session }: { host: CloudHost; session: HostedSession }) {
  const evidence = useCloudWorkerEvidence(host.client, session);
  const [expanded, setExpanded] = useState<boolean>();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState("");
  const complete = session.status === "completed" && session.lastTerminalTurn?.outcome === "completed" && !evidence.error;
  const show = expanded ?? (!complete || !!evidence.issue);
  const stop = async () => {
    if (!evidence.stop || stopping) return;
    setStopping(true);
    setNotice("");
    try { await evidence.stop(); }
    catch { setNotice("Stop unconfirmed. Check this worker before retrying."); }
    finally { setStopping(false); evidence.refresh(); void host.refresh(session.id); }
  };
  return <section className={box} aria-label={"Cloud worker " + session.dispatch?.worker}>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-expanded={show} onClick={() => setExpanded(!show)} aria-label="Worker details">
        <ChevronDown size={15} className={show ? "" : "-rotate-90"}/></button>
      <button type="button" onClick={() => host.open(session.id)} className="flex items-center gap-1 font-medium text-sky-300 hover:underline">
        <Cloud size={15}/> LegionCode Cloud · {session.dispatch?.worker}<ArrowUpRight size={13}/>
      </button>
      <span className="text-xs text-zinc-300" role="status">{stopping ? "Stopping…" : evidence.phase}</span>
      {evidence.stop && <button type="button" className={button} disabled={stopping} onClick={() => void stop()}>Stop</button>}
    </div>
    {show && <div className="mt-2 space-y-1 break-words pl-6 text-xs text-zinc-300">
      <p>{session.repository} · {session.dispatch?.destination.branch} · {session.activityContext?.environmentName ??
        (session.dispatch?.destination.snapshotId ? "Saved environment" : "Fresh checkout")}</p>
      <p>{evidence.latest}</p>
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
      {!complete && !evidence.stop && <button type="button" className={button} onClick={() => host.open(session.id)}>
        {session.status === "waiting_for_approval" ? "Review request" : "Review in chat"}</button>}
    </div>}
    <div hidden={!show}><CloudWorkerFollowup host={host} session={session} /></div>
  </section>;
}
