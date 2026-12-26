import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  Folder,
  Search,
  SquarePen,
} from "lucide-react";
import Image from "next/image";
import { agentIconSrc } from "@/lib/agent-icon";
import { statusStyles } from "./run-status";
import { tasks, type RunStatus } from "./mock-tasks";

export default function LeftSidebar({
  active,
  statuses,
  select,
  back,
  forward,
}: {
  active: number;
  statuses: RunStatus[];
  select: (n: number) => void;
  back?: () => void;
  forward?: () => void;
}) {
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
        <span className="text-lg font-semibold tracking-[-0.04em] text-zinc-100">
          Legion<span className="text-zinc-500">Code</span>
        </span>
        <button
          type="button"
          aria-label="Search chats"
          className="ml-auto cursor-default p-1"
          disabled
        >
          <Search size={17} />
        </button>
      </div>
      <button
        onClick={() => select(-1)}
        className="mb-4 flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-white/10"
      >
        <SquarePen size={17} />
        New chat
      </button>
      <p className="px-2 pb-1 text-[13px] text-zinc-500">Projects</p>
      {Array.from(new Set(tasks.map((t) => t.project))).map((project) => (
        <details key={project} open className="mb-3">
          <summary className="flex cursor-pointer items-center gap-2 p-2 text-zinc-200">
            <Folder size={16} />
            {project}
          </summary>
          {tasks
            .filter((t) => t.project === project)
            .map((t) => {
              const index = tasks.indexOf(t);
              const status = statuses[index];
              const { Icon, color } = statusStyles[status];
              return (
                <button
                  key={index}
                  onClick={() => select(index)}
                  aria-pressed={active === index}
                  className="flex w-full items-center gap-2 rounded-lg py-2.5 px-2 text-left text-[13px] text-zinc-400 hover:bg-white/5 aria-pressed:bg-white/10 aria-pressed:text-white"
                >
                  <Image
                    alt=""
                    width={17}
                    height={17}
                    unoptimized
                    className={
                      t.agent === "LegionCode"
                        ? "-mx-0.5 size-[21px] shrink-0"
                        : "shrink-0"
                    }
                    src={agentIconSrc(t.agent)}
                  />
                  <span className="min-w-0">
                    <span className="block truncate">{t.title}</span>
                    <span className="mt-1 flex items-center gap-1 text-[11px] text-zinc-400">
                      {t.agent}
                      <span className="mx-0.5 text-zinc-600">·</span>
                      <Icon size={12} className={color} />
                      <span
                        className={
                          status === "Needs approval" ? "text-amber-300" : ""
                        }
                      >
                        {status}
                      </span>
                    </span>
                  </span>
                  {t.location === "Cloud" && (
                    <Cloud
                      aria-label="Cloud"
                      size={13}
                      className="ml-auto shrink-0"
                    />
                  )}
                </button>
              );
            })}
        </details>
      ))}
      <div className="mt-auto flex items-center gap-2.5 px-2 pt-3 pb-1">
        <span className="grid size-7 place-items-center rounded-full bg-[#d5ccfd] text-xs font-medium text-[#33225b]">
          A
        </span>
        Alex
      </div>
    </aside>
  );
}
