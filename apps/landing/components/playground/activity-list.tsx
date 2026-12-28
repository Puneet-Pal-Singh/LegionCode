import { useState } from "react";
import Image from "next/image";
import {
  Activity,
  Check,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Cloud,
  Laptop,
  Undo2,
} from "lucide-react";
import LegionCodeMark from "@/components/logo/legioncode-mark";
import { agentIconSrc } from "@/lib/agent-icon";
import type { ChatListProps } from "./left-sidebar";
import { tasks, type DemoRun } from "./mock-tasks";

type Group = "Working" | "Done" | "Settled";

function groupFor(run: DemoRun): Group {
  if (run.status === "Running" || run.status === "Needs approval")
    return "Working";
  return run.settled ? "Settled" : "Done";
}

function ActivityRow({
  index,
  active,
  select,
  runs,
  settle,
}: ChatListProps & { index: number }) {
  const task = tasks[index];
  const run = runs[index];
  const group = groupFor(run);
  const Placement = task.location === "Cloud" ? Cloud : Laptop;
  const Action = run.settled ? Undo2 : Check;
  const age =
    run.updated >= 0
      ? "now"
      : task.minutesAgo < 60
        ? task.minutesAgo + "m"
        : Math.floor(task.minutesAgo / 60) + "h";
  const action = run.settled ? "Move to Done" : "Settle";
  return (
    <div className="group relative">
      <button
        onClick={() => select(index)}
        aria-pressed={active === index}
        className="block w-full rounded-lg border border-transparent px-2 py-2 text-left hover:bg-zinc-900/60 aria-pressed:border-white/10 aria-pressed:bg-white/[.055]"
      >
        <span className="flex items-center gap-1.5 text-xs text-zinc-400">
          <span
            aria-hidden
            className={`grid size-3.5 place-items-center rounded text-[9px] font-semibold uppercase ${task.project === "atlas" ? "bg-indigo-400/15 text-indigo-300" : "bg-teal-400/15 text-teal-300"}`}
          >
            {task.project.slice(0, 2)}
          </span>
          {task.project}
          <span
            className={`ml-auto flex items-center gap-2 ${group !== "Working" ? "group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:mr-7" : ""}`}
          >
            {age}
            {run.unread && (
              <span
                aria-label="Unread"
                className="size-1.5 rounded-full bg-sky-400"
              />
            )}
          </span>
        </span>
        <span className="my-1 block truncate text-zinc-100">{task.title}</span>
        <span className="flex items-center gap-1.5 text-xs text-zinc-400">
          <Placement size={13} />
          <span className="min-w-0 flex-1 truncate">{task.location}</span>
          {run.status === "Running" && (
            <span className="flex items-center gap-1 text-sky-300">
              <Activity size={12} />
              Working
            </span>
          )}
          {run.status === "Needs approval" && (
            <span className="flex items-center gap-1 text-amber-300">
              <CircleAlert size={12} />
              Needs you
            </span>
          )}
          {run.status === "Stopped" && (
            <span className="flex items-center gap-1">
              <CircleStop size={12} />
              Stopped
            </span>
          )}
          {task.agent === "LegionCode" ? (
            <span role="img" aria-label="LegionCode">
              <LegionCodeMark className="size-3.5" />
            </span>
          ) : (
            <Image
              alt={task.agent}
              src={agentIconSrc(task.agent)}
              width={14}
              height={14}
              className="opacity-80"
              unoptimized
            />
          )}
        </span>
      </button>
      {group !== "Working" && (
        <button
          aria-label={action + " " + task.title}
          title={action}
          onClick={() => settle([index], !run.settled)}
          className="absolute top-1 right-1 rounded-md p-1.5 text-zinc-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-white/10 hover:text-white [@media(hover:none)]:opacity-100"
        >
          <Action size={15} />
        </button>
      )}
    </div>
  );
}

function ActivitySection({
  group,
  indices,
  ...list
}: ChatListProps & { group: Group; indices: number[] }) {
  const [open, setOpen] = useState(group !== "Settled");
  const [limit, setLimit] = useState(5);
  if (!indices.length && group !== "Settled") return null;
  return (
    <section className={group === "Settled" ? "mt-auto pt-2" : ""}>
      <div className="flex items-center text-zinc-400">
        <button
          aria-expanded={open}
          className="flex h-9 flex-1 items-center gap-1 px-2 hover:text-white"
          onClick={() => setOpen(!open)}
        >
          {group} <span className="ml-auto text-xs">{indices.length}</span>
          <ChevronRight size={13} className={open ? "rotate-90" : ""} />
        </button>
        {group === "Done" && (
          <button
            className="px-2 py-2 text-xs hover:text-white"
            onClick={() => list.settle(indices, true)}
          >
            Settle all
          </button>
        )}
      </div>
      {open && (
        <>
          {indices.slice(0, limit).map((index) => (
            <ActivityRow key={index} index={index} {...list} />
          ))}
          {indices.length > limit && (
            <button
              className="px-2 py-2 text-zinc-400 hover:text-white"
              onClick={() => setLimit(limit + 10)}
            >
              Show more
            </button>
          )}
          {!indices.length && (
            <p className="px-2 py-2 text-xs text-zinc-500">
              No settled chats yet
            </p>
          )}
        </>
      )}
    </section>
  );
}

export default function ActivityList(list: ChatListProps) {
  const { runs } = list;
  const ordered = runs
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(runs[b].status === "Needs approval") -
          Number(runs[a].status === "Needs approval") ||
        runs[b].updated - runs[a].updated,
    );
  return (
    <div className="flex min-h-full flex-col gap-1">
      {(["Working", "Done", "Settled"] as const).map((group) => (
        <ActivitySection
          key={group}
          group={group}
          indices={ordered.filter((i) => groupFor(runs[i]) === group)}
          {...list}
        />
      ))}
    </div>
  );
}
