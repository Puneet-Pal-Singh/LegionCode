import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  Folder,
  Search,
  SquarePen,
} from "lucide-react";
import { useState } from "react";
import { tasks } from "./mock-tasks";
import LegionCodeMark from "@/components/logo/legioncode-mark";

export default function LeftSidebar({
  active,
  select,
  back,
  forward,
}: {
  active: number;
  select: (n: number) => void;
  back?: () => void;
  forward?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const matches = tasks.filter((t) =>
    (t.project + " " + t.title).toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <aside className="flex h-full flex-col overflow-auto bg-[#0c0c0e] px-3 pb-3 text-sm text-zinc-300">
      <div className="flex h-12 shrink-0 items-center gap-2 px-2">
        <span aria-hidden className="size-3 rounded-full bg-[#ff5f57]" />
        <span aria-hidden className="size-3 rounded-full bg-[#febc2e]" />
        <span aria-hidden className="size-3 rounded-full bg-[#28c840]" />
        <button
          className="ml-auto p-1 hover:text-white disabled:text-zinc-700"
          aria-label="Go back"
          disabled={!back}
          onClick={back}
        >
          <ArrowLeft size={17} />
        </button>
        <button
          className="p-1 hover:text-white disabled:text-zinc-700"
          aria-label="Go forward"
          disabled={!forward}
          onClick={forward}
        >
          <ArrowRight size={17} />
        </button>
      </div>
      <div className="mb-1 flex h-14 shrink-0 items-center gap-2 px-2">
        <LegionCodeMark className="size-6 text-white" />
        <span className="text-lg font-semibold tracking-tight text-white">
          LegionCode
        </span>
        <button
          aria-label="Search chats"
          aria-expanded={searching}
          className="ml-auto rounded p-1 hover:bg-white/10"
          onClick={() => {
            setSearching(!searching);
            setSearch("");
          }}
        >
          <Search size={17} />
        </button>
      </div>
      {searching ? (
        <input
          aria-label="Filter chats"
          placeholder="Search chats"
          className="mb-3 w-full rounded-md bg-white/10 p-2"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      ) : (
        <button
          onClick={() => select(-1)}
          className="mb-4 flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-white/10"
        >
          <SquarePen size={17} />
          New chat
        </button>
      )}
      <p className="px-2 pb-1 text-[13px] text-zinc-500">Projects</p>
      {Array.from(new Set(matches.map((t) => t.project))).map((project) => (
        <details key={project} open className="mb-3">
          <summary className="flex cursor-pointer items-center gap-2 p-2 text-zinc-200">
            <Folder size={16} />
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
                  className="flex w-full items-center gap-2 rounded-lg py-2.5 pr-2 pl-4 text-left text-[13px] text-zinc-400 hover:bg-white/5 aria-pressed:bg-white/10 aria-pressed:text-white"
                >
                  <span className="truncate">{t.title}</span>
                  {t.location === "Cloud" && (
                    <Cloud aria-label="Cloud" size={13} className="shrink-0" />
                  )}
                  <span className="ml-auto text-[11px] text-zinc-500">
                    {t.time.split(" ")[0]}
                  </span>
                </button>
              );
            })}
        </details>
      ))}
      {!matches.length && (
        <p className="p-2 text-zinc-400">No matching chats</p>
      )}
      <div className="mt-auto flex items-center gap-2.5 px-2 pt-3 pb-1">
        <span className="grid size-7 place-items-center rounded-full bg-[#d5ccfd] text-xs font-medium text-[#33225b]">
          MC
        </span>
        Maya Chen
      </div>
    </aside>
  );
}
