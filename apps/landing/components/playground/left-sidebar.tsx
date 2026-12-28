import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronUp,
  Folder,
  FolderOpen,
  ListFilter,
  PanelLeft,
  Search,
  SquarePen,
} from "lucide-react";
import { useState } from "react";
import DemoPopover from "./demo-popover";
import ActivityList from "./activity-list";
import { statusStyles } from "./run-status";
import { tasks, type DemoRun } from "./mock-tasks";

const projects = Array.from(new Set(tasks.map((task) => task.project)));
type View = "Projects" | "Activity";

export interface ChatListProps {
  active: number;
  runs: DemoRun[];
  select: (index: number) => void;
  settle: (indices: number[], settled: boolean) => void;
}

function ProjectFolder({
  project,
  active,
  runs,
  select,
}: Pick<ChatListProps, "active" | "runs" | "select"> & { project: string }) {
  const [expanded, setExpanded] = useState(false);
  const chats = tasks
    .map((task, i) => ({ task, i }))
    .filter(({ task }) => task.project === project);
  return (
    <details open className="group/folder">
      <summary className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-white/5">
        <Folder size={16} className="group-open/folder:hidden" />
        <FolderOpen size={16} className="hidden group-open/folder:block" />
        {project}
      </summary>
      {chats.slice(0, expanded ? chats.length : 5).map(({ task, i }) => {
        const { status, unread } = runs[i];
        const { Icon, color } = statusStyles[status];
        return (
          <button
            key={i}
            onClick={() => select(i)}
            aria-pressed={active === i}
            aria-label={`${task.title}, ${status}${unread ? ", unread" : ""}`}
            title={`${task.title} · ${status}`}
            className="flex h-9 w-full items-center gap-2 rounded-lg pr-2 pl-8 text-left hover:bg-white/5 aria-pressed:bg-white/[.09] aria-pressed:text-white"
          >
            <span className="min-w-0 flex-1 truncate">{task.title}</span>
            {status !== "Ready for review" && (
              <Icon
                size={15}
                className={
                  status === "Running" ? "motion-safe:animate-spin" : color
                }
              />
            )}
            {unread && <span className="size-1.5 rounded-full bg-sky-400" />}
          </button>
        );
      })}
      {chats.length > 5 && !expanded && (
        <button
          className="flex h-9 items-center gap-1 pl-8 text-zinc-400 hover:text-white"
          onClick={() => setExpanded(true)}
        >
          Show more <ChevronUp size={14} className="rotate-180" />
        </button>
      )}
    </details>
  );
}

export default function LeftSidebar({
  view,
  setView,
  hide,
  back,
  forward,
  ...list
}: ChatListProps & {
  view: View;
  setView: (view: View) => void;
  hide: () => void;
  back?: () => void;
  forward?: () => void;
}) {
  return (
    <aside
      aria-label="Workspace navigation"
      className="flex h-full flex-col overflow-hidden bg-black text-[13px] text-zinc-300"
    >
      <div className="hidden h-10 shrink-0 items-center gap-2 px-3 text-zinc-400 lg:flex">
        <button
          className="rounded-md bg-zinc-800 p-1.5 text-zinc-100 hover:bg-zinc-700"
          onClick={hide}
          aria-label="Hide sidebar"
        >
          <PanelLeft size={15} />
        </button>
        <button
          className="ml-auto p-1 hover:text-white disabled:text-zinc-700"
          aria-label="Go back"
          disabled={!back}
          onClick={back}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          className="p-1 hover:text-white disabled:text-zinc-700"
          aria-label="Go forward"
          disabled={!forward}
          onClick={forward}
        >
          <ArrowRight size={16} />
        </button>
      </div>
      <div className="relative flex h-12 shrink-0 items-center gap-2 px-4">
        <span className="mr-auto text-lg font-semibold tracking-[-0.04em] text-zinc-100">
          Legion<span className="text-zinc-500">Code</span>
        </span>
        <DemoPopover
          label="Sidebar view"
          trigger={<ListFilter size={18} aria-hidden />}
          triggerClass="rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-white aria-expanded:bg-white/10"
          position="right-10 top-10 w-40"
        >
          {(close) => (
            <>
              <p className="px-2 py-1 text-xs text-zinc-400">View</p>
              {(["Projects", "Activity"] as const).map((option) => (
                <button
                  key={option}
                  className="flex w-full items-center justify-between px-2 py-2"
                  aria-pressed={view === option}
                  onClick={() => {
                    setView(option);
                    close();
                  }}
                >
                  {option}
                  {view === option && <Check size={14} />}
                </button>
              ))}
            </>
          )}
        </DemoPopover>
        <button
          type="button"
          aria-label="Search chats"
          className="cursor-default p-1 text-zinc-400"
          disabled
        >
          <Search size={17} />
        </button>
      </div>
      <button
        onClick={() => list.select(-1)}
        className="mx-2 flex h-10 shrink-0 items-center gap-2 rounded-lg px-2 hover:bg-white/10"
      >
        <SquarePen size={16} /> New chat
      </button>
      <nav
        aria-label="Chats"
        className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-2 [scrollbar-width:thin]"
      >
        <div hidden={view !== "Projects"}>
          <p className="px-2 py-2 text-zinc-400">Projects</p>
          {projects.map((project) => (
            <ProjectFolder key={project} project={project} {...list} />
          ))}
        </div>
        <div hidden={view !== "Activity"} className="h-full">
          <ActivityList {...list} />
        </div>
      </nav>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-t border-white/10 px-5">
        <span className="grid size-6 place-items-center rounded-full bg-zinc-800 text-[10px] font-medium text-white">
          AM
        </span>
        Alex Morgan
      </div>
    </aside>
  );
}
