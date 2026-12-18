import { useEffect, useState } from "react";
import { Github, Search } from "lucide-react";
import type { AppServerClient } from "@legioncode/sdk";
import type { CloudEnvironmentDefinition } from "@repo/platform-protocol";

type Repository = CloudEnvironmentDefinition["repositories"][number];
export const field = "w-full rounded-xl border border-white/15 bg-black/15 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-400 focus:outline-none";
export const secondary = "rounded-full bg-white/10 px-3 py-2 text-sm font-medium hover:bg-white/15 disabled:opacity-40";
export const primary = "rounded-full bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-40";
export const repoName = (repo: Repository) => repo.owner + "/" + repo.name;

export function CloudEnvironmentEditor({ draft, change, current, listRepositories }: {
  draft: CloudEnvironmentDefinition;
  change: (draft: CloudEnvironmentDefinition) => void;
  current: Repository;
  listRepositories?: AppServerClient["listRepositories"];
}) {
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const [repos, setRepos] = useState<Repository[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState("loading");
  useEffect(() => {
    if (!listRepositories) return;
    let active = true;
    setState("loading");
    void listRepositories({ type: "all", sort: "updated", perPage: 100 }).then(({ repositories }) => {
      if (!active) return;
      setRepos(repositories.map(repo => ({ id: String(repo.id), owner: repo.owner.login, name: repo.name })));
      setState("ready");
    }, () => { if (active) setState("error"); });
    return () => { active = false; };
  }, [listRepositories, attempt]);
  const choices = Array.from(new Map([current, ...draft.repositories, ...repos].map(repo => [repo.id, repo])).values());
  const matches = choices.filter(repo => (!owner || owner === repo.owner) &&
    repoName(repo).toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="space-y-4">
    <label className="block">Environment name
      <input className={field + " mt-1.5"} value={draft.name} maxLength={80}
        onChange={e => change({ ...draft, name: e.target.value })} />
    </label>
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span>Select repositories · {draft.repositories.length} of 8</span>
        <label className="flex min-w-0 items-center gap-1.5 text-zinc-300"><Github size={15} aria-hidden />
          <select aria-label="GitHub owner" className="max-w-48 rounded-lg bg-zinc-800 p-1" value={owner} onChange={e => setOwner(e.target.value)}>
            <option value="">All owners</option>
            {Array.from(new Set(choices.map(repo => repo.owner))).map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
      </div>
      <label className="relative block"><Search className="absolute left-3 top-3 text-zinc-400" size={15} aria-hidden />
        <input type="search" className={field + " pl-9"} placeholder="Search repositories" aria-label="Search repositories"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
      <div className="mt-2 max-h-40 overflow-auto">
        {matches.map(repo => {
          const checked = draft.repositories.some(r => r.id === repo.id);
          return <label key={repo.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-white/5">
            <input type="checkbox" className="size-4 accent-white" checked={checked} disabled={!checked && draft.repositories.length >= 8}
              onChange={() => change({ ...draft, repositories: checked
                ? draft.repositories.filter(r => r.id !== repo.id) : [...draft.repositories, repo] })} />
            <span className="truncate"><span className="text-zinc-400">{repo.owner}/</span>{repo.name}</span>
            {repo.id === current.id && <small className="ml-auto shrink-0 text-zinc-400">Current project</small>}
          </label>;
        })}
        {listRepositories && state === "loading" && <p role="status">Loading GitHub repositories…</p>}
        {state === "error" && <p role="alert">Couldn’t load GitHub repositories. <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
        {state === "ready" && !matches.length && <p>No matches in the most recent 100 repositories.</p>}
      </div>
      <p className="mt-2 text-xs text-zinc-400">Each chat checks out its current project. The other repositories are listed for context.</p>
    </div>
    <label className="block">Install script
      <textarea className={field + " mt-1.5 font-mono"} rows={3} maxLength={8192} spellCheck={false}
        placeholder="Optional commands to install dependencies" value={draft.installScript}
        onChange={e => change({ ...draft, installScript: e.target.value })} />
    </label>
    <label className="block">Startup instructions
      <textarea className={field + " mt-1.5"} rows={3} maxLength={4096}
        placeholder="How should the agent start and verify the project?" value={draft.startInstructions}
        onChange={e => change({ ...draft, startInstructions: e.target.value })} />
    </label>
    <p className="text-xs text-zinc-400">Keep secrets out of these fields. Applying an environment adds these instructions to your message for review.</p>
  </div>;
}
