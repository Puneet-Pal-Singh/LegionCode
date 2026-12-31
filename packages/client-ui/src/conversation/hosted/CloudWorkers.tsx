import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { Cloud, GitBranch, LoaderCircle, Plus, X } from "lucide-react";
import { ICON_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../actionStyles.js";
import { HandoffHistory } from "../../harness/handoffHistory.js";
import { safeChatText } from "./chatExchange.js";
import { cloudDestination, cloudReviewReceipt, prepareAgentHandoff } from "@legioncode/sdk";
import type { HostedWorkspaceConfiguration } from "@repo/platform-protocol";
import { cloudRequest } from "./cloudIntent.js";
import { rememberCloudBatch } from "./cloudSupervision.js";
import { cloudChildren, launchWorker, planWorkers, type CloudHost, type CloudJob, type Proposal } from "./cloudDispatch.js";
import type { SpawnedChat } from "./ChatPopup.js";
import { ChatTray } from "./CloudWorkerTray.js";
import { SavedChatDirectory } from "./StartedChatDirectory.js";

export const CloudWorkerHost = createContext<CloudHost | null>(null);
type Review = { cloudRole?: "explore"; key: string; original: string; count: number; assignments?: string[]; proposal?: Proposal };

async function deliver(host: CloudHost, jobs: CloudJob[], active: () => boolean, launched: Set<string>) {
  const results = await Promise.allSettled(jobs.map(async job => {
    try {
      launched.add(await launchWorker(host, job, active));
    } finally {
      if (active()) await host.refresh(job.sessionId).catch(() => undefined);
    }
  }));
  const failed = jobs.filter((_, i) => results[i]?.status === "rejected");
  const first = results.find(result => result.status === "rejected");
  return { failed, message: first ? "Worker " + failed.map(job => job.dispatch.worker).join(", ") + " · " +
    (first.reason instanceof Error ? first.reason.message : "Check the original request before retrying.") : "" };
}

type Direct = { key: string; original: string; jobs?: CloudJob[]; error?: string };

export function useCloudWorkers(input: string, write: (text: string) => void, binding?: CloudHost | null,
  selection?: CloudHost["selection"], local: readonly SpawnedChat[] = []) {
  const context = useContext(CloudWorkerHost);
  const history = useContext(HandoffHistory);
  const source = binding === undefined ? context : binding;
  const host = source && selection ? { ...source, selection: {
    providerId: selection.providerId, modelId: selection.modelId,
  } } : source;
  const [review, setReview] = useState<Review>();
  const key = JSON.stringify([host?.owner, host?.source, host?.workspaceId]);
  const latest = useRef(input);
  latest.current = input;
  const [direct, setDirect] = useState<Direct>();
  const active = useRef<Direct | undefined>(undefined);
  useLayoutEffect(() => () => { active.current = undefined; }, [key, host?.client]);
  const parent = host ?? context;
  if (parent?.sessions.some(s => parent.source.kind === "hosted" && s.id === parent.source.id && s.dispatch)) return {};
  if (!host && parent) return { panel: <SavedChatDirectory host={parent} local={local} /> };
  if (!host) return { panel: local.length ? <ChatTray local={local} sessions={[]} /> : null };
  const children = cloudChildren(host);
  const current = review?.key === key ? review : undefined;
  const pending = direct?.key === key ? active.current || direct.error ? direct :
    { ...direct, error: "Delivery interrupted. Check the original request before retrying." } : undefined;
  const request = cloudRequest(input);
  const begin = (item: Review) => { if (!pending && !current) setReview(item); };

  // Only an actual Send can start a batch. Rendering or restoring a draft
  // never runs this path. A retry reuses just the unconfirmed jobs.
  async function send(target: CloudHost, item: Direct, assignments: string[]) {
    if (active.current) return;
    active.current = item;
    const isActive = () => active.current === item;
    setDirect(item);
    let jobs = item.jobs;
    try {
      if (!jobs) {
        const { workspaceId } = target;
        if (!workspaceId) throw new Error("Missing project");
        if (request?.continuation) {
          const previous = history().filter(message => message.role === "user").at(-1);
          const instruction = assignments[0]!;
          const context = previous && prepareAgentHandoff([previous], instruction, { mode: "recent", bytes: 4096, activity: false });
          if (!context?.included || context.shortened || !previous || safeChatText(previous.text, 4096) !== previous.text ||
              /\b(?:local only|do not delegate|no delegation|do not retry|do not upload|never upload|no cloud)\b/iu.test(previous.text)) {
            setDirect({ ...item, error: "Describe what to run in Cloud explicitly. No previous messages were sent." });
            return;
          }
          assignments = [context.text];
        }
        if (assignments.some(task => safeChatText(task, task.length) !== task)) {
          setDirect({ ...item, error: "Remove credentials from the assignment and use HTTP secrets in Cloud settings." });
          return;
        }
        const project = await target.client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true });
        if (!isActive()) return;
        if (!project.checkoutAuthority) throw new Error("Missing Cloud authorization");
        const name = request?.environmentName?.toLowerCase();
        const environment = name && project.catalog?.environments.find(entry =>
          entry.published?.name.toLowerCase() === name && entry.snapshot?.repositories[0]?.id === project.repository.providerRepoId);
        if (name && !environment) {
          setDirect({ ...item, error: "That environment isn’t published for this repository. Check its name and primary repository." });
          return;
        }
        jobs = planWorkers({ ...target, cloudRole: request?.cloudRole }, project, assignments, undefined, environment ? environment.id : undefined);
        rememberCloudBatch(target, jobs);
        setDirect({ ...item, jobs });
      }
      const result = await deliver(target, jobs, isActive, new Set());
      if (!isActive()) return;
      if (result.failed.length) {
        setDirect({ ...item, jobs: result.failed, error: result.message });
        return;
      }
      if (latest.current === item.original) write("");
      setDirect(undefined);
    } catch {
      if (isActive()) setDirect({ ...item, jobs, error: "Couldn’t verify the Cloud project. Check access and try again." });
    } finally {
      if (isActive()) active.current = undefined;
    }
  }

  return {
    command: !pending ? { name: "cloud", description: "Use /cloud explore for read-only research or /cloud exec for a task",
      run: () => begin({ key, count: 1, original: input }) } : undefined,
    review: request ? (forceReview = false) => {
      if (pending || current) return;
      if (request.direct && (!host.workspaceId || (forceReview && (request.continuation || request.environmentName)))) {
        setDirect({ key, original: input, error: !host.workspaceId ? "Link this project to its GitHub repository before sending work to Cloud." :
          "Use Build mode without a running goal to send this Cloud task." });
        return;
      }
      if (forceReview || !request.direct || !host.workspaceId)
        return begin({ key, count: request.count, original: input, assignments: request.assignments, cloudRole: request.cloudRole });
      void send(host, { key, original: input }, request.assignments);
    } : undefined,
    panel: pending || current || children.length || local.length ? <div key={key}>
      {pending && <div className="mb-1 flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs text-zinc-300">
        {pending.error ? <>
          <span role="alert" className="min-w-0 flex-1 text-amber-200 [overflow-wrap:anywhere]">{pending.error}</span>
          {pending.jobs && <button className={SECONDARY_BUTTON} type="button"
            onClick={() => void send(host, { key, original: pending.original, jobs: pending.jobs }, [])}>Recheck</button>}
          <button className={ICON_BUTTON} type="button" aria-label="Dismiss" onClick={() => setDirect(undefined)}><X size={14} /></button>
        </> : <>
          <LoaderCircle className="motion-safe:animate-spin" size={14} aria-hidden="true" />
          <span role="status">{pending.jobs ? "Starting " + pending.jobs.length + (pending.jobs.length === 1 ? " Cloud chat" : " Cloud chats") : "Checking Cloud project…"}</span>
        </>}
      </div>}
      {current && <DispatchReview host={host} review={current} close={() => setReview(undefined)}
        accepted={() => {
          if (latest.current === current.original) write("");
          setReview(undefined);
        }} />}
      {(children.length > 0 || local.length > 0) && <ChatTray host={host} sessions={children} local={local} />}
    </div> : null,
  };
}

export function DispatchReview({ host, review, close, accepted, canSend, onDispatch, stop }: {
  stop?: () => void;
  onDispatch?: () => void;
  host: CloudHost; review: Review; close: (receipt?: string) => void; accepted: (receipt: string) => void; canSend?: () => boolean;
}) {
  const [open, setOpen] = useState(!review.proposal);
  const [followUp, setFollowUp] = useState(!review.proposal);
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
  const [routes, setRoutes] = useState<NonNullable<Proposal["routes"]>>(() => tasks.map(() => "skip"));
  const [destinations, setDestinations] = useState<NonNullable<Proposal["destinations"]>>(() => tasks.map(() => null));
  const choices = project && review.proposal ? planWorkers.destinations(project) : [];
  const remote = (index: number) => routes[index] === "build" || routes[index] === "explore";
  const selected = tasks.filter((_, index) => !review.proposal || remote(index));
  const local = review.proposal && host.source.kind === "local" && host.localPeer?.sourceId === host.source.id;
  const missing = review.proposal && tasks.some((_, i) => remote(i) && !destinations[i]);
  const canReport = !review.proposal || (routes.every((_, i) => i < 2 || !remote(i)) &&
    (host.source.kind === "hosted" || !!host.reportLocal));
  const ready = selected.length ? !!project && !missing && selected.every(t => t.trim()) : !!review.proposal;
  const current = useRef(canSend);
  current.current = canSend;
  const stopped = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const proposalReview = !!review.proposal;
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<CloudJob[]>();
  // Retain the original slots across retries of only the unconfirmed jobs.
  const batch = useRef<CloudJob[]>([]);
  const launched = useRef(new Set<string>());
  const receipt = () => cloudReviewReceipt(review.assignments ?? tasks, batch.current,
    { tasks, admitted: launched.current, routes });
  const locked = useRef(false);
  const mounted = useRef(false);
  const { client, workspaceId } = host;
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    mounted.current = true;
    let stale = false;
    setProject(undefined);
    setError("");
    if (workspaceId && open) void client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true })
      .then(result => {
        if (stale) return;
        if (result.workspaceId !== workspaceId) throw new Error("Cloud project changed.");
        if (!result.checkoutAuthority) {
          setError("Cloud authorization is unavailable. Reopen this review after reconnecting.");
          return;
        }
        if (proposalReview) {
          if (!planWorkers.destinations(result).length) throw new Error("No eligible checkouts");
        } else cloudDestination(result);
        setProject(result);
      }).catch(() => { if (!stale) setError("Check GitHub access and publish a Cloud environment or select a fresh checkout."); });
    return () => { controller.abort(); stale = true; mounted.current = false; };
  }, [client, workspaceId, open, proposalReview]);
  const target = project && !review.proposal ? cloudDestination(project) : undefined;
  const environment = project?.catalog?.environments.find(entry => entry.id === target?.environmentId);
  const send = async () => {
    if (locked.current || stopped.current || current.current?.() === false ||
        (!pending && (!ready || (!local && routes.includes("local"))))) return;
    if (!pending && !selected.length) return accepted(receipt());
    const signal = lifetime.current?.signal;
    if (!project || !signal || signal.aborted) return;
    locked.current = true;
    setSending(true);
    setError("");
    try {
      if (!pending && selected.some(task => safeChatText(task, task.length) !== task))
        throw new Error("Remove credentials from the selected Cloud assignments.");
      const proposal = review.proposal && { ...review.proposal, routes, destinations };
      const jobs = pending ?? planWorkers({ ...host, cloudRole: review.cloudRole }, project, tasks, proposal);
      if (!pending) batch.current = jobs;
      onDispatch?.();
      if (!pending && followUp && canReport) rememberCloudBatch(host, jobs);
      setPending(jobs);
      const { failed, message } = await deliver(host, jobs, () => !signal.aborted && !stopped.current && current.current?.() !== false, launched.current);
      if (signal.aborted || stopped.current || current.current?.() === false) return;
      if (!failed.length) return accepted(receipt());
      setPending(failed);
      setError(review.proposal ? "Delivery unconfirmed for assignment " + failed.map(job => job.dispatch.worker).join(", ") + ". Check Recents or retry the same request." : message);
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
    close(pending && review.proposal ? receipt() : undefined);
  };
  if (!open) return <div className="mb-2 flex flex-wrap items-center gap-2 px-2 text-sm text-zinc-200">
    <Cloud size={16} aria-hidden="true" />
    <span className="mr-auto">Review {tasks.length} {tasks.length === 1 ? "assignment" : "assignments"}?</span>
    {stop && <button type="button" className={SECONDARY_BUTTON} onClick={stop}>Stop parent</button>}
    <button type="button" className={SECONDARY_BUTTON} onClick={() => close()}>Decline</button>
    <button type="button" className={PRIMARY_BUTTON} onClick={() => setOpen(true)}>Review</button>
  </div>;
  return <dialog ref={dialog} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[94dvh] w-[min(40rem,94vw)] max-w-none overflow-auto rounded-[20px] border border-white/10 bg-[#1c1c1e] p-0 text-left text-sm text-zinc-100 shadow-2xl backdrop:bg-black/65">
    <div className="flex max-h-[92dvh] flex-col">
      <header className="flex shrink-0 items-center gap-2.5 px-5 pt-4 pb-3">
        <Cloud size={18} aria-hidden="true" />
        <h2 id={title} className="mr-auto text-lg font-semibold tracking-tight">{review.cloudRole ? "Explore in Cloud · Read-only" : review.proposal ? "Route assignments" : "Delegate to Cloud"}</h2>
        <button type="button" disabled={sending} aria-label="Close review" className={ICON_BUTTON} onClick={dismiss}><X size={16} /></button>
      </header>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 pb-4 [overflow-wrap:anywhere]">
        {!workspaceId ? <p>Cloud is unavailable without a linked repository.</p> :
          project ? <div className="space-y-1 text-xs text-zinc-400">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-300">
              <span className="font-medium">{project.repository.fullName}</span>
              <span className="inline-flex min-w-0 items-center gap-1"><GitBranch size={13} className="shrink-0" aria-hidden="true" />{project.selectedBranch}</span>
              {!review.proposal && <span>· {environment?.published?.name ?? "Fresh checkout"}</span>}
            </p>
            {environment?.snapshot?.repositories.map(repo => <p key={repo.id}>{repo.owner}/{repo.name} · {repo.commit.slice(0, 10)}</p>)}
            <p>{review.cloudRole ? "Explore only reads the repository." : project.checkoutAuthority === "signed" ? "Commands require approval." :
              "This deployment supports file edits. Builds after edits require a verified Cloud command runner."}</p>
          </div> : !error && <p role="status">Checking destination…</p>}
        {selected.length > 0 && review.proposal && <p className="text-xs text-zinc-400">
          {selected.length} Cloud {selected.length === 1 ? "request" : "requests"}. Capacity limits may prevent some
          workers from starting. Retry only unconfirmed requests here. Stopping the parent leaves admitted workers independent.
          {!canReport && " Open worker chats for results. Automatic reporting is unavailable for this selection."}
        </p>}
        {selected.length > 0 && review.proposal && canReport && <label className="flex items-center gap-2 text-zinc-300">
          <input type="checkbox" disabled={!!pending || sending} checked={followUp}
            onChange={event => setFollowUp(event.target.checked)} />
          Send results back to this chat when the work finishes
        </label>}
        {(workspaceId || review.proposal) && tasks.map((task, index) => <div key={index} className="space-y-2">
          {review.proposal && <select aria-label={"Route assignment " + (index + 1)}
            className="rounded-lg bg-zinc-800 px-2 py-1.5" disabled={!!pending || sending}
            value={routes[index]} onChange={event => {
              const route = event.target.value;
              if (route === "skip" || route === "explore" || route === "build" || (local && route === "local")) {
                setFollowUp(false);
                setRoutes(routes.map((current, i) => i === index ? route : current));
                setDestinations(destinations.map((choice, i) => i === index ? null : choice));
                setTasks(tasks.map((text, i) => i === index && route === "local" ? review.assignments?.[i] ?? text : text));
              }
            }}>
            <option value="skip">Skip this assignment</option>
            {local && <option value="local">Keep original task in this local chat</option>}
            <option disabled={!choices.length} value="explore">Cloud Explore · Read-only</option>
            <option disabled={!choices.length} value="build">Cloud Build · Edits allowed</option>
          </select>}
          {review.proposal && remote(index) && <div className="space-y-1">
            <select aria-label={"Checkout for assignment " + (index + 1)}
              className="max-w-full rounded-lg bg-zinc-800 px-2 py-1.5" disabled={!!pending || sending}
              value={destinations[index] ? destinations[index]?.environmentId ?? "fresh" : ""}
              onChange={event => {
                const choice = choices.find(item => (item.environmentId ?? "fresh") === event.target.value);
                setFollowUp(false);
                setDestinations(destinations.map((item, i) => index === i ? choice ?? null : item));
              }}>
              <option value="">Choose a checkout</option>
              {choices.map(choice => {
                const entry = project?.catalog?.environments.find(item => item.id === choice.environmentId);
                return <option key={choice.environmentId ?? "fresh"} value={choice.environmentId ?? "fresh"}>
                  {entry ? entry.published?.name + " · " + entry.id.slice(0, 8) : "Fresh checkout"}
                </option>;
              })}
            </select>
            {project?.catalog?.environments.find(item => item.id === destinations[index]?.environmentId)
              ?.snapshot?.repositories.map(repo => <p className="text-xs text-zinc-400" key={repo.id}>
                {repo.owner}/{repo.name} · {repo.commit.slice(0, 10)}
              </p>)}
          </div>}
          <label className="block font-medium">
            {tasks.length === 1 ? "Assignment" : "Worker " + (index + 1)}
            <textarea className="mt-1.5 block max-h-[26dvh] min-h-20 w-full resize-none overflow-auto rounded-xl border border-white/10 bg-black/25 px-3 py-2.5 text-sm leading-relaxed font-normal outline-none [field-sizing:content] placeholder:text-zinc-500 focus:border-white/35 disabled:opacity-70"
              rows={3} maxLength={review.proposal ? 4096 : undefined} value={task} disabled={!!pending || sending || (!!review.proposal && !remote(index))}
              placeholder="Describe the task and how to verify it"
              onChange={event => setTasks(tasks.map((text, i) => i === index ? event.target.value : text))} />
          </label>
        </div>)}
        {!review.proposal && !pending && workspaceId && <button type="button" className="flex items-center gap-1.5 text-zinc-300 hover:text-white"
          onClick={() => setTasks(tasks.length === 1 ? [...tasks, ""] : tasks.slice(0, 1))}>
          {tasks.length === 1 ? <><Plus size={14} />Add worker</> : <><X size={14} />Remove second worker</>}</button>}
        {review.proposal && routes.includes("local") && <p className="text-xs text-zinc-300">
          Confirming keeps the marked original tasks in this local chat with its existing permissions. No local child chat starts.
        </p>}
        {workspaceId && <p className="text-xs leading-relaxed text-zinc-400">Each worker gets only its assignment in a separate checkout. Local files and chat history stay here. Remove any secrets before sending.</p>}
      </div>
      <footer className="shrink-0 border-t border-white/10 px-5 py-3">
        {error && <p role="alert" className="mb-3 max-h-[16dvh] overflow-auto text-xs text-amber-200 [overflow-wrap:anywhere]">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {stop && <button type="button" className={SECONDARY_BUTTON} onClick={() => {
            stopped.current = true;
            stop();
          }}>Stop parent</button>}
          <button type="button" disabled={sending} className={SECONDARY_BUTTON} onClick={dismiss}>{pending ? "Dismiss" : "Cancel"}</button>
          {!workspaceId && !review.proposal && host.chooseProject ? <button type="button" className={PRIMARY_BUTTON}
            onClick={() => { dismiss(); host.chooseProject?.(); }}>Choose project</button> :
            <button type="button" className={PRIMARY_BUTTON} disabled={(!pending && !ready) || sending}
              onClick={() => void send()}>{sending ? <><LoaderCircle className="motion-safe:animate-spin" size={14} />Confirming…</> : pending ? "Recheck original request" : !selected.length ? "Confirm choices" : "Start in Cloud"}</button>}
        </div>
      </footer>
    </div>
  </dialog>;
}
