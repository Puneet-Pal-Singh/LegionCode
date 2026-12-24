import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Cloud, GitBranch, LoaderCircle, Plus, X } from "lucide-react";
import { ICON_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../actionStyles.js";
import { cloudDestination } from "@legioncode/sdk";
import type { HostedWorkspaceConfiguration } from "@repo/platform-protocol";
import { cloudRequest, launchWorker, planWorkers, type CloudHost, type CloudJob, type Proposal } from "./cloudDispatch.js";
import { CloudWorkerTray } from "./CloudWorkerTray.js";

export const CloudWorkerHost = createContext<CloudHost | null>(null);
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
    panel: current || children.length ? <div key={key}>
      {current && <DispatchReview host={host} review={current} close={() => setReview(undefined)}
        accepted={() => {
          if (latest.current === current.original) write("");
          setReview(undefined);
        }} />}
      {children.length > 0 && <CloudWorkerTray host={host} sessions={children} />}
    </div> : null,
  };
}

export function DispatchReview({ host, review, close, accepted, canSend }: {
  host: CloudHost; review: Review; close: (accepted: string[], uncertain: string[]) => void; accepted: (ids: string[]) => void; canSend?: () => boolean;
}) {
  const [open, setOpen] = useState(!review.proposal);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    element.querySelector<HTMLTextAreaElement>("textarea:enabled")?.focus();
    return () => element.close();
  }, [open]);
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
  const dismiss = () => {
    if (locked.current) return;
    if (review.proposal && !pending) return setOpen(false);
    close([...launched.current], pending?.map(job => job.sessionId) ?? []);
  };
  if (!open) return <div className="mb-2 flex flex-wrap items-center gap-2 px-2 text-sm text-zinc-200">
    <Cloud size={16} aria-hidden="true" />
    <span className="mr-auto">Delegate to {tasks.length === 1 ? "a Cloud worker" : "two Cloud workers"}?</span>
    <button type="button" className={SECONDARY_BUTTON} onClick={() => close([], [])}>Decline</button>
    <button type="button" className={PRIMARY_BUTTON} onClick={() => setOpen(true)}>Review</button>
  </div>;
  return <dialog ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[94dvh] w-[min(40rem,94vw)] max-w-none overflow-auto rounded-[20px] border border-white/10 bg-[#1c1c1e] p-0 text-left text-sm text-zinc-100 shadow-2xl backdrop:bg-black/65">
    <div className="flex max-h-[92dvh] flex-col">
      <header className="flex shrink-0 items-center gap-2.5 px-5 pt-4 pb-3">
        <Cloud size={18} aria-hidden="true" />
        <h2 id={title} className="mr-auto text-lg font-semibold tracking-tight">Delegate to Cloud</h2>
        <button type="button" disabled={sending} aria-label="Close review" className={ICON_BUTTON} onClick={dismiss}><X size={16} /></button>
      </header>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 pb-4 [overflow-wrap:anywhere]">
        {!workspaceId ? <p>Link this project to a Cloud repository to continue.</p> :
          project ? <div className="space-y-1 text-xs text-zinc-400">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-300">
              <span className="font-medium">{project.repository.fullName}</span>
              <span className="inline-flex min-w-0 items-center gap-1"><GitBranch size={13} className="shrink-0" aria-hidden="true" />{project.selectedBranch}</span>
              <span>· {environment?.published?.name ?? "Fresh checkout"}</span>
            </p>
            {environment?.snapshot?.repositories.map(repo => <p key={repo.id}>{repo.owner}/{repo.name} · {repo.commit.slice(0, 10)}</p>)}
            <p>{target?.authority === "signed" ? "Commands require approval." :
              "Repository access only. Builds and shell commands are unavailable."}</p>
          </div> : !error && <p role="status">Checking destination…</p>}
        {workspaceId && tasks.map((task, index) => <label key={index} className="block font-medium">
          {tasks.length === 1 ? "Assignment" : "Worker " + (index + 1)}
          <textarea className="mt-1.5 block max-h-[26dvh] min-h-20 w-full resize-none overflow-auto rounded-xl border border-white/10 bg-black/25 px-3 py-2.5 text-sm leading-relaxed font-normal outline-none [field-sizing:content] placeholder:text-zinc-500 focus:border-white/35 disabled:opacity-70"
            rows={3} value={task} disabled={!!pending || sending}
            placeholder="Describe the task and how to verify it"
            onChange={event => setTasks(tasks.map((text, i) => i === index ? event.target.value : text))} />
        </label>)}
        {!pending && workspaceId && <button type="button" className="flex items-center gap-1.5 text-zinc-300 hover:text-white"
          onClick={() => setTasks(tasks.length === 1 ? [...tasks, ""] : tasks.slice(0, 1))}>
          {tasks.length === 1 ? <><Plus size={14} />Add worker</> : <><X size={14} />Remove second worker</>}</button>}
        {workspaceId && <p className="text-xs leading-relaxed text-zinc-400">Each worker gets only its assignment in a separate checkout. Local files and chat history stay here. Remove any secrets before sending.</p>}
      </div>
      <footer className="shrink-0 border-t border-white/10 px-5 py-3">
        {error && <p role="alert" className="mb-3 max-h-[16dvh] overflow-auto text-xs text-amber-200 [overflow-wrap:anywhere]">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" disabled={sending} className={SECONDARY_BUTTON} onClick={dismiss}>{pending ? "Dismiss" : "Cancel"}</button>
          {!workspaceId && host.chooseProject ? <button type="button" className={PRIMARY_BUTTON}
            onClick={() => { dismiss(); host.chooseProject?.(); }}>Choose project</button> :
            <button type="button" className={PRIMARY_BUTTON} disabled={!project || tasks.some(t => !t.trim()) || sending}
              onClick={() => void send()}>{sending ? <><LoaderCircle className="motion-safe:animate-spin" size={14} />Confirming…</> : pending ? "Recheck original request" : "Start in Cloud"}</button>}
        </div>
      </footer>
    </div>
  </dialog>;
}
