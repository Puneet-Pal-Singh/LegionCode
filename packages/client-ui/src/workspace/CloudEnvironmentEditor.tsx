import { EnvironmentAccess } from "./EnvironmentAccess.js";
import type { SecretWrites } from "./EnvironmentEntries.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { EnvironmentScript } from "./EnvironmentScript.js";
import { useState } from "react";
import { useCloudRepositories } from "./useCloudRepositories.js";
import { Cloud, Github, Pencil, Search, Trash2 } from "lucide-react";
import type { AppServerClient } from "@legioncode/sdk";
import type { CloudEnvironmentDefinition } from "@repo/platform-protocol";

type Repository = CloudEnvironmentDefinition["repositories"][number];
export const field = "w-full rounded-xl border border-white/15 bg-black/15 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-blue-500 focus:outline-none";
export const secondary = "rounded-xl bg-white/[0.06] px-3 py-1.5 text-sm font-medium hover:bg-white/15 disabled:opacity-40";
export const primary = "rounded-full bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-40";
export const repoName = (repo: Repository) => repo.owner + "/" + repo.name;

export function CloudEnvironmentEditor({ draft, change, current, picking, listRepositories, embedded, branch, selecting, writes = [] }: {
  draft: CloudEnvironmentDefinition;
  writes?: SecretWrites;
  change: (draft: CloudEnvironmentDefinition, writes?: SecretWrites) => void;
  current: Repository;
  picking: boolean;
  embedded?: boolean;
  branch?: string;
  selecting?: boolean;
  listRepositories?: AppServerClient["listRepositories"];
}) {
  const [renaming, rename] = useState(false);
  const [selection, setSelection] = useState<CloudEnvironmentDefinition>();
  const [script, setScript] = useState<"installScript" | "startInstructions">();
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState(selecting ? "" : current.owner);
  const [selectedOnly, filter] = useState(false);
  const { repos: loaded, state, hasMore, loadMore, retry } = useCloudRepositories(
    current.id, picking ? listRepositories : undefined, { type: "all", sort: "updated" },
  );
  const repos = loaded.map(repo => ({ id: String(repo.id), owner: repo.owner.login, name: repo.name }));
  const choices = Array.from(new Map([current, ...draft.repositories, ...repos].map(repo => [repo.id, repo])).values());
  const matches = choices.filter(repo => (!selectedOnly || draft.repositories.some(r => r.id === repo.id)) && (!owner || owner === repo.owner) &&
    repoName(repo).toLowerCase().includes(query.trim().toLowerCase()));
  if (picking) return <div className="space-y-4">
    <div className={selecting ? "flex items-center gap-3" : "text-center"}>
      {selecting ? <span className="mr-auto">GitHub owner</span> : <>
      <div className="mx-auto mb-6 grid h-16 w-20 -rotate-6 place-items-center rounded-xl border border-sky-300/50 bg-sky-600 text-sky-50 shadow-lg"
        style={{ backgroundImage: "linear-gradient(#ffffff20 1px,transparent 1px),linear-gradient(90deg,#ffffff20 1px,transparent 1px)", backgroundSize: "10px 10px" }}>
        <Cloud size={44} strokeWidth={1.35} aria-hidden />
      </div>
      <h2 className="text-2xl font-semibold tracking-tight">Create a cloud environment</h2>
      <p className="mx-auto mt-2 max-w-md text-zinc-400">LegionCode helps you set up the tools your repositories need. Reuse that setup across cloud chats.</p></>}
      <label className="my-4 inline-flex items-center gap-1.5 text-zinc-300"><Github size={16} aria-hidden />
        <select aria-label="GitHub owner" className="max-w-56 rounded-lg bg-zinc-800 p-1" value={owner} onChange={e => setOwner(e.target.value)}>
          <option value="">All owners</option>
          {Array.from(new Set(choices.map(repo => repo.owner))).map(value => <option key={value}>{value}</option>)}
        </select>
      </label>
    </div>
    <div>
      <div className="mb-3 flex items-center justify-between">
        <span>Select repositories</span>
        <select className="rounded-lg bg-zinc-800 p-1 text-zinc-400" aria-label="Filter repositories" value={selectedOnly ? "selected" : "all"} onChange={e => filter(e.target.value === "selected")}>
          <option value="all">All</option><option value="selected">Selected</option>
        </select>
      </div>
      <label className="relative block"><Search className="absolute left-3 top-3 text-zinc-400" size={15} aria-hidden />
        <input type="search" className="w-full rounded-full border border-white/15 bg-transparent py-2 pl-9 pr-4 focus:border-blue-500 focus:outline-none" placeholder="Search" aria-label="Search repositories"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <div className="mt-2 max-h-52 overflow-auto">
        {matches.map(repo => {
          const checked = draft.repositories.some(r => r.id === repo.id);
          return <label key={repo.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-white/5">
            <input type="checkbox" className="size-4 accent-white" checked={checked} disabled={!checked && draft.repositories.length >= 8}
              onChange={() => change({ ...draft, repositories: checked
                ? draft.repositories.filter(r => r.id !== repo.id) : [...draft.repositories, repo] })} />
            <span className="truncate"><span className="text-zinc-400">{repo.owner}/</span>{repo.name}</span>
            {(draft.repositories[0]?.id === repo.id || repo.id === current.id) && <small className="ml-auto shrink-0 text-zinc-400">
              {draft.repositories[0]?.id === repo.id ? "Primary" : "Current project"}</small>}
          </label>;
        })}
        {listRepositories && state === "loading" && <p role="status">Loading GitHub repositories…</p>}
        {state === "error" && <p role="alert">Couldn’t load GitHub repositories. <button type="button" className="underline" onClick={() => void retry()}>Retry</button></p>}
        {state === "denied" && <p role="alert">Manage GitHub access in Settings → Git, then <button type="button" className="underline" onClick={() => void retry()}>retry</button>.</p>}
        {state === "ready" && !matches.length && <p>No matching repositories{hasMore ? " in the loaded list" : ""}.</p>}
      </div>
      {hasMore && !selectedOnly && <button type="button" className={secondary + " mt-2"} onClick={() => void loadMore()}>Load more repositories</button>}
    </div>
  </div>;
  const identity = <>
    {!renaming && draft.name ? <button type="button" aria-label="Edit environment name"
      className="flex max-w-full items-center gap-3 text-base font-medium" onClick={() => rename(true)}>
      <span className="truncate">{draft.name}</span><Pencil size={15} className="shrink-0 text-zinc-400"/>
    </button> : <label className="block">Environment name
      <input className={field + " mt-1.5"} value={draft.name} maxLength={80} autoFocus
        onBlur={() => rename(false)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        onChange={e => change({ ...draft, name: e.target.value })} />
    </label>}
    <label className="block">Description
      <textarea className={field + " mt-1.5"} rows={2} maxLength={600} placeholder="Describe when to use this environment"
        value={draft.description ?? ""} onChange={e => change({ ...draft, description: e.target.value })} />
    </label>
  </>;
  return <div className="min-w-0 space-y-6 text-[14px] leading-5">
    {selection && <EnvironmentDialog title="Manage repositories" width={540} close={() => setSelection(undefined)}
      disabled={!selection.repositories.length || JSON.stringify(selection.repositories) === JSON.stringify(draft.repositories)}
      save={() => { change(selection); setSelection(undefined); }}>
      <CloudEnvironmentEditor picking selecting current={current} draft={selection} change={setSelection} listRepositories={listRepositories} />
    </EnvironmentDialog>}
    {script && <EnvironmentScript install={script === "installScript"} value={draft[script]} close={() => setScript(undefined)}
      save={value => { change({ ...draft, [script]: value }); setScript(undefined); }} />}
    {embedded ? <details className="group">
      <summary className="flex cursor-pointer items-center gap-2 text-lg font-medium tracking-tight">
        Cloud environment configuration
        <Pencil size={14} className="text-zinc-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" />
      </summary>
      <div className="mt-3 space-y-3">{identity}</div>
    </details> : identity}
    <div>
      <div className="mb-2 flex items-center justify-between font-medium">Repositories
        <button type="button" className={secondary} onClick={() => setSelection(draft)}>Manage</button>
      </div>
      <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/[0.05] px-4">
        {draft.repositories.map((repo, index) => <div className="flex items-center gap-3 py-3" key={repo.id}>
          <Github size={16} className="shrink-0" /><span className="min-w-0">
            <span className="block truncate" title={repoName(repo)}>{repoName(repo)}</span>
            {!embedded && <small className="block truncate text-xs text-zinc-400">
              {index === 0 && repo.id === current.id ? branch : index === 0 ? "Primary repository" : "Default branch"}
            </small>}
          </span>

            <button type="button" disabled={draft.repositories.length === 1} className="ml-auto rounded p-1 text-zinc-400 hover:text-white disabled:opacity-30"
              aria-label={"Remove " + repoName(repo)} onClick={() => change({ ...draft, repositories: draft.repositories.filter(item => item.id !== repo.id) })}>
              <Trash2 size={15} />
            </button>
        </div>)}
      </div>
    </div>
    <div>
      <h3 className="mb-2 font-medium">Scripts</h3>
      <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/[0.05] px-4">
        {(["installScript", "startInstructions"] as const).map(key => {
          const title = key === "installScript" ? "Install script" : "Start skill";
          return <button key={key} type="button" aria-label={title} onClick={() => setScript(key)}
            className="flex min-h-11 w-full items-center gap-3 py-3 text-left hover:text-white">
            <span className="max-w-[65%] shrink-0">{title}
              {!embedded && key === "installScript" && <small className="block text-xs text-zinc-400">Runs on the next environment build.</small>}
            </span>
            <span className={"min-w-0 flex-1 truncate text-zinc-400 " + (draft[key] ? "font-mono" : "text-right")}>
              {draft[key] || "Not set"}
            </span>
            <Pencil size={15} className="shrink-0 text-zinc-400" />
          </button>;
        })}
      </div>
    </div>
    <EnvironmentAccess compact={embedded} access={draft.access} writes={writes} change={(access, values) => change({ ...draft, access }, values)} />
    {!draft.access && <p className="text-xs text-zinc-400">Legacy runtime defaults still apply. Edit an access setting to enable this policy on the next build.</p>}
  </div>;
}
