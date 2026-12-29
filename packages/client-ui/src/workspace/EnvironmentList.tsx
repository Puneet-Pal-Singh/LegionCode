import { cloudEnvironmentLimits } from "@repo/platform-protocol";
import { useState } from "react";
import { Cloud, Ellipsis, FolderGit2, Lock, MessageCircle, Pencil, Plus, Search, Trash2 } from "lucide-react";
import type { CloudEnvironmentCatalog } from "@repo/platform-protocol";
import { PRIMARY_BUTTON as primary } from "../actionStyles.js";
import { repoName } from "./CloudEnvironmentEditor.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";

type Entry = CloudEnvironmentCatalog["environments"][number];

export function EnvironmentList({ catalog, currentId, busy, create, edit, resume, remove, select }: {
  catalog: CloudEnvironmentCatalog;
  currentId: string;
  busy: boolean;
  create: () => void;
  edit: (item: Entry) => void;
  resume?: (item: Entry) => void;
  remove: (item: Entry) => void;
  select: (id: string | null) => void;
}) {
  const [vault, setVault] = useState(false);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<Entry>();
  const full = catalog.environments.length >= cloudEnvironmentLimits.environments;
  const selected = catalog.defaults?.[currentId];
  const matches = catalog.environments.flatMap(item => {
    const { draft, published } = item;
    const access = draft.access;
    const keys = access ? [...access.secrets, ...access.variables].filter(k => k.scope === "personal").map(k => k.key) : [];
    if (vault && !keys.length) return [];
    const terms = [draft.name, draft.description, published?.name, ...draft.repositories.map(repoName),
      ...published?.repositories.map(repoName) ?? [], ...vault ? keys : []];
    return terms.join(" ").toLowerCase().includes(query.trim().toLowerCase()) ? [{ item, keys }] : [];
  });
  const action = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/10";
  return <section aria-label="Cloud environments" className="space-y-3 text-[14px] text-zinc-100">
    <div className="flex">
      {["Environments", "Personal vault"].map((label, index) => <button key={label} type="button"
        aria-pressed={vault === Boolean(index)} onClick={() => { setVault(Boolean(index)); setQuery(""); }}
        className="rounded-lg px-2 py-1 text-[13px] text-zinc-400 aria-pressed:bg-white/5 aria-pressed:text-white">{label}</button>)}
    </div>
    {vault && <p className="text-zinc-400">Personal keys in saved drafts. Open an environment to manage its secrets and variables.</p>}
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex min-h-7 min-w-32 flex-1 items-center gap-2 rounded-full border border-white/20 px-3 py-1 focus-within:border-zinc-500">
        <Search size={15} className="text-zinc-400"/>
        <input className="min-w-0 flex-1 bg-transparent outline-none" type="search" value={query} placeholder="Search"
          aria-label={vault ? "Search personal keys" : "Search environments"} onChange={e => setQuery(e.target.value)} />
      </label>
      {!vault && <button type="button" className={primary} disabled={busy || full}
        onClick={create}><Plus size={16}/>Create environment</button>}
    </div>
    {!vault && full && <p role="status">All {cloudEnvironmentLimits.environments} environment slots are in use. You can edit an existing environment.</p>}
    <div className="divide-y divide-white/10">
      <div className="pb-2 pt-5 text-xs text-zinc-400">Environment</div>
      {matches.map(({ item, keys }) => {
        const { draft, published, snapshot } = item;
        const badge = !published ? "Unpublished" : !snapshot ? "Rebuild required"
          : JSON.stringify(draft) !== JSON.stringify(published) ? "Unpublished edits" : selected === item.id ? "Default" : "";
        const description = vault ? keys.join(", ") : draft.description;
        return <div key={item.id} className="flex items-center gap-2">
          <button type="button" disabled={busy} className="min-w-0 flex-1 space-y-1 py-[10px] text-left hover:bg-white/5"
            aria-label={"Edit " + draft.name} onClick={() => edit(item)}>
            <span className="flex items-center gap-2"><span className="truncate font-medium">{draft.name}</span>
              {badge && <span className="shrink-0 rounded-md border border-white/10 px-2 text-xs text-zinc-400">{badge}</span>}</span>
            {description && <span className="block truncate text-zinc-300">{description}</span>}
            <span className="flex items-center gap-1.5 text-[12px] text-zinc-400">
              <FolderGit2 size={15} className="shrink-0"/><span className="truncate">{repoName(draft.repositories[0]!)}</span>
              {draft.repositories.length > 1 && "+" + (draft.repositories.length - 1)} · <Lock size={12}/> Private
            </span>
          </button>
          {!vault && <details className="relative" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.stopPropagation(); event.preventDefault(); event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }}>
            <summary aria-label={"Actions for " + draft.name} className="cursor-pointer list-none rounded-full p-2 text-zinc-400 hover:bg-white/10">
              <Ellipsis size={16}/>
            </summary>
            <fieldset disabled={busy} className="absolute right-0 z-20 mt-1 w-56 ui-surface-popover p-1.5"
              onClick={event => { if (event.target instanceof Element && event.target.closest("button")) event.currentTarget.closest("details")!.open = false; }}>
              <button type="button" className={action} onClick={() => edit(item)}><Pencil size={15}/>Edit</button>
              {resume && <button type="button" className={action} onClick={() => resume(item)}><MessageCircle size={15}/>Continue setup</button>}
              {snapshot && published?.repositories[0]?.id === currentId && <button type="button" className={action}
                onClick={() => select(selected === item.id ? null : item.id)}><Cloud size={15}/>{selected === item.id ? "Use fresh checkout" : "Use for new chats"}</button>}
              <button type="button" className={action + " text-rose-400"} onClick={() => setDeleting(item)}><Trash2 size={15}/>Delete environment</button>
            </fieldset>
          </details>}
        </div>;
      })}
      {!matches.length && <p className="py-5 text-center text-zinc-400">{query ? "No matches" : vault ? "No personal keys" : "No saved environments yet"}</p>}
    </div>
    {deleting && <EnvironmentDialog title="Delete environment?" danger action="Delete environment" width={420}
      close={() => setDeleting(undefined)} save={() => { remove(deleting); setDeleting(undefined); }}>
      Delete <strong>{deleting.draft.name}</strong>? Existing chats keep their snapshots but lose access to its HTTP secrets.
    </EnvironmentDialog>}
  </section>;
}
