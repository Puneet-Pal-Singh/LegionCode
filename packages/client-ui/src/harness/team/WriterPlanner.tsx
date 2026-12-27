import { useEffect, useState, useSyncExternalStore } from "react";
import { GitBranch, Plus, X } from "lucide-react";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { captureTarget, requiresFreeReview, routeKey, type TeamModel } from "./assignments.js";
import { containsCredential } from "./reviewSource.js";
import type { ChatBuilder } from "./TeamPlanner.js";
import { matchingAssignment, type TeamSession, type WriterJob, type WriterTask } from "./TeamSession.js";

type Choice = { key: string; name: string; icon: string; target: WriterJob["target"] };

function choices(builders: readonly ChatBuilder[], options: TeamModel[]): Choice[] {
  const routes: Choice[] = [];
  const accounts = new Map<string, Set<string>>();
  for (const builder of builders) {
    const ids = accounts.get(builder.source) ?? new Set<string>();
    accounts.set(builder.source, ids.add(builder.accountId));
  }
  for (const { key, label, source, modelId, accountId, admissionId } of builders) {
    if (!admissionId || accounts.get(source)?.size !== 1) continue;
    routes.push({ key: JSON.stringify([key, admissionId]), name: label, icon: source, target: {
      harness: "native", providerId: source, credentialId: accountId, admissionId, modelId, label: source.slice(0, 120),
    } });
  }
  for (const model of options) {
    if (model.canWrite) routes.push({ key: routeKey(model), name: model.label + " · " + model.account,
      icon: model.harness === "antigravity" ? "gemini" : model.harness, target: captureTarget(model) });
  }
  return routes;
}

const action = "inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 hover:bg-white/10 disabled:opacity-40";

export function WriterPlanner({ team, builders = [], options, text, close, refresh, branch, pending }: {
  team: TeamSession; builders?: readonly ChatBuilder[]; options: TeamModel[]; text: string;
  close: () => void; refresh: () => Promise<void>; branch?: string | null; pending: boolean;
}) {
  const { writerDraft } = useSyncExternalStore(team.subscribe, team.snapshot);
  const tasks = writerDraft?.tasks ?? [{ key: "", prompt: text }];
  const submitted = writerDraft?.unconfirmed;
  const setTasks = (next: WriterTask[]) => team.editWriters(next);
  const routes = choices(builders, options);
  const [occupied, setOccupied] = useState<Set<string> | null>();
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    const { client, sessionId } = team.owner;
    setOccupied(undefined);
    if (pending) return;
    const timer = setTimeout(() => { active = false; setOccupied(null); }, 30_000);
    void Promise.all([client.listSessions(), client.listArchivedSessions()]).then(pages => {
      if (active) setOccupied(new Set(pages.flat().filter(row => row.writer?.parentSessionId === sessionId)
        .map(row => row.id)));
    }).catch(() => { if (active) setOccupied(null); }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); };
  }, [team, pending, revision]);
  const reused = tasks.filter(task => occupied?.has(matchingAssignment(task)?.childSessionId ?? "")).length;
  const limit = occupied ? Math.min(4, 8 - occupied.size + reused) : 4;
  const jobs = tasks.flatMap(task => {
    const saved = matchingAssignment(task);
    if (saved) return [{ target: saved.target, prompt: saved.prompt }];
    const route = routes.find(item => item.key === task.key);
    return route && task.prompt.trim() ? [{ target: route.target, prompt: task.prompt.trim() }] : [];
  });
  const sensitive = tasks.some(task => containsCredential(task.prompt));
  const freeOnly = tasks.some(task => requiresFreeReview(task.prompt));
  const waitingForBranch = branch === null && tasks.some(task => !matchingAssignment(task));
  const duplicate = new Set(jobs.map(job => JSON.stringify(job))).size !== jobs.length;
  const tooLong = tasks.some(task => task.prompt.length > 24000);
  const ready = !pending && !!occupied && !waitingForBranch && !freeOnly && !sensitive &&
    !duplicate && !tooLong && jobs.length === tasks.length && (submitted || jobs.length <= limit);
  async function start() {
    if (!ready) return;
    const failures = await team.launch(jobs, refresh, branch ?? undefined);
    if (failures?.length === 0) close();
  }

  if (limit <= 0 && !writerDraft) return <p>This chat has eight writers including archived chats. Start another chat for more builds.</p>;
  return <div className="grid min-w-0 gap-2">
    {!routes.length && <p role="status">Connect one workspace account for a provider in Settings.
      External agents need repository access and approval support to build.</p>}
    <div className="flex items-start gap-2 text-zinc-400">
      <GitBranch aria-hidden size={15} className="mt-0.5 shrink-0" />
      <span>Each writer starts in a separate checkout. Only its task is sent.
        Review approvals in the child chat. Your draft stays here.</span>
    </div>
    <div className="max-h-[32vh] min-w-0 divide-y divide-white/10 overflow-y-auto">
      {tasks.map((task, index) => {
        const route = routes.find(item => item.key === task.key);
        function edit(change: Partial<WriterTask>) {
          setTasks(tasks.map((item, i) => i === index ? { ...item, ...change } : item));
        }
        return <fieldset key={index} disabled={pending} className="grid min-w-0 gap-1.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-zinc-400">{index + 1}</span>
            {route && <ProviderIcon providerId={route.icon} className="!size-4 shrink-0" />}
            <select disabled={submitted} aria-label={"Model for task " + (index + 1)} value={route?.key ?? ""}
              onChange={event => edit({ key: event.currentTarget.value })}
              className="min-w-0 flex-1 truncate rounded-md bg-zinc-800 p-1.5 text-zinc-100">
              <option value="" disabled>{matchingAssignment(task)?.target.label ?? "Choose a writer"}</option>
              {routes.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
            </select>
            {tasks.length > 1 && !submitted && <button type="button" aria-label={"Remove task " + (index + 1)}
              onClick={() => setTasks(tasks.filter(item => item !== task))} className={action}><X size={14} /></button>}
          </div>
          <span className="break-all text-zinc-400">Branch · {matchingAssignment(task)?.branch ?? branch ?? (branch === null ? "Loading…" : "Workspace selection")}</span>
          <textarea aria-label={"Task " + (index + 1)} rows={2} maxLength={24000} placeholder="What should this writer change?"
            className="min-w-0 resize-y rounded-md border border-white/10 bg-transparent p-2 focus:border-[var(--lc-color-accent)]"
            readOnly={submitted} value={task.prompt} onChange={event => edit({ prompt: event.currentTarget.value })}
            onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }} />
        </fieldset>;
      })}
    </div>
    {freeOnly && <p role="alert">These connections can’t verify a zero-cost task.</p>}
    {!pending && occupied === undefined && <p role="status">Checking active and archived writers…</p>}
    {occupied === null && <p role="alert">Couldn’t count active and archived writers.
      <button type="button" className={action} onClick={() => reload(value => value + 1)}>Refresh</button></p>}
    {submitted ? <div role="status">Retry checks each remaining launch first. Editing creates a new writer.
      Check child chats before changing tasks.
      <button type="button" disabled={pending} className={action + " underline"} onClick={() => setTasks(tasks)}>Resume editing</button>
    </div> : sensitive ? <p role="alert">Remove credentials from the task before sharing.</p>
      : tooLong ? <p role="alert">Shorten each task to 24,000 characters.</p>
      : tasks.length > limit ? <p role="alert">Remove a task to stay within eight writers.</p>
      : duplicate ? <p role="alert">Give each writer a distinct assignment.</p>
      : <p className="text-zinc-400">Workspace models use the provider’s connected account. Review-only agents are hidden.</p>}
    <div className="flex flex-wrap justify-between gap-1">
      <button type="button" className={action} disabled={tasks.length >= limit || pending || submitted}
        onClick={() => setTasks([...tasks, { key: "", prompt: "" }])}><Plus size={13} /> Add task</button>
      <button type="button" className={action + " bg-white/10 font-medium"} disabled={!ready} onClick={() => void start()}>
        {pending ? "Starting…" : submitted ? "Check and retry" : tasks.length === 1 ? "Start build" : "Start " + tasks.length + " builds"}
      </button>
    </div>
  </div>;
}
