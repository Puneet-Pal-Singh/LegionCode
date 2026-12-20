import { Cloud, Folder, Search, SquarePen } from "lucide-react";
import { useState } from "react";
import { tasks } from "./mock-tasks";
import { site } from "@/lib/site";

export default function LeftSidebar({
  active,
  select,
}: {
  active: number;
  select: (n: number) => void;
}) {
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const matches = tasks.filter((t) =>
    (t.project + " " + t.title).toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <aside className="flex h-full flex-col overflow-auto bg-[#0c0c0e] p-3 text-zinc-300">
      <div className="flex h-7 shrink-0 items-center gap-2 px-2">
        <span aria-hidden className="size-3 rounded-full bg-[#ff5f57]" />
        <span aria-hidden className="size-3 rounded-full bg-[#febc2e]" />
        <span aria-hidden className="size-3 rounded-full bg-[#28c840]" />
        <button
          aria-label="Search chats"
          aria-expanded={searching}
          className="ml-auto rounded p-1 hover:bg-white/10"
          onClick={() => {
            setSearching(!searching);
            setSearch("");
          }}
        >
          <Search size={16} />
        </button>
      </div>
      {searching ? (
        <input
          aria-label="Filter chats"
          placeholder="Search chats"
          className="my-3 w-full rounded-md bg-white/10 p-2"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      ) : (
        <button
          onClick={() => select(-1)}
          className="my-3 flex items-center gap-2 rounded-lg p-2 hover:bg-white/10"
        >
          <SquarePen size={16} />
          New chat
        </button>
      )}
      <p className="px-2 pb-1 text-xs text-zinc-400">Projects</p>
      {Array.from(new Set(matches.map((t) => t.project))).map((project) => (
        <details key={project} open className="mb-2">
          <summary className="flex cursor-pointer items-center gap-2 p-2 text-zinc-200">
            <Folder size={15} />
            {project}
          </summary>
          {matches
            .filter((t) => t.project === project)
            .map((t) => {
              const index = tasks.indexOf(t);
              return (
                <button
                  key={index}
                  onClick={() => select(index)}
                  aria-pressed={active === index}
                  className="flex w-full items-center gap-2 rounded-lg py-2 pr-2 pl-4 text-left text-zinc-400 hover:bg-white/5 aria-pressed:bg-white/10 aria-pressed:text-white"
                >
                  <span className="truncate">{t.title}</span>
                  {t.location === "Cloud" && (
                    <Cloud size={13} className="shrink-0" />
                  )}
                  <span className="ml-auto text-[11px] text-zinc-500">
                    {t.time}
                  </span>
                </button>
              );
            })}
        </details>
      ))}
      {!matches.length && (
        <p className="p-2 text-zinc-400">No matching chats</p>
      )}
      <a
        href={site.githubUrl}
        className="mt-auto flex items-center gap-2 p-2 hover:text-white"
      >
        <span className="grid size-6 place-items-center rounded-full bg-zinc-700 text-xs">
          LC
        </span>{" "}
        LegionCode
      </a>
    </aside>
  );
}
