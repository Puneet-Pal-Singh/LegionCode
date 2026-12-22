"use client";

import { useCloudTour } from "@/hooks/use-cloud-tour";
import "./cloud-section.css";
import {
  ArrowRight,
  Box,
  ChevronRight,
  Laptop,
  Settings2,
  FileText,
  SlidersHorizontal,
  Plug,
  CheckCircle2,
  CircleDashed,
  GitBranch,
  LockKeyhole,
  ShieldQuestion,
} from "lucide-react";

import CloudLandscape from "./cloud-landscape";

const jobs = [
  {
    Icon: CircleDashed,
    task: "Live incident timeline",
    branch: "feat/live-incidents",
    status: "Running",
    color: "text-blue-400",
  },
  {
    Icon: ShieldQuestion,
    task: "Partition audit events",
    branch: "db/partition-events",
    status: "Needs approval",
    color: "text-amber-300",
  },
  {
    Icon: CheckCircle2,
    task: "Regional failover",
    branch: "edge/failover",
    status: "Ready for review",
    color: "text-emerald-400",
  },
];

const views = [
  {
    title: "Agents work while your Mac sleeps",
    copy: "Start a Cloud task on your Mac. Pick up the same chat in a browser to approve a command, change direction or review the diff.",
    name: "Activity",
    Icon: Laptop,
  },
  {
    title: "One sandbox per task",
    copy: "Start two agents from the same branch. Each gets its own checkout, so they can edit the same file independently.",
    name: "Sandboxed environments",
    Icon: Box,
  },
  {
    title: "Set up your project once",
    copy: "Share project instructions and files, set Cloud environment variables and connect MCP servers from Desktop.",
    name: "Project settings",
    Icon: Settings2,
  },
];

export default function CloudSection() {
  const { track, stage, active, select } = useCloudTour(views.length);
  return (
    <section
      id="cloud"
      aria-labelledby="cloud-title"
      className="scroll-mt-16 border-t border-white/10 py-14 lg:py-20"
    >
      <div ref={track}>
        <div ref={stage} className="cloud-stage sticky">
          <div className="cloud-heading mb-9 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <h2
              id="cloud-title"
              className="text-3xl font-medium tracking-[-0.05em] text-white sm:text-5xl"
            >
              LegionCode Cloud
            </h2>
            <a
              href="/cloud/"
              className="inline-flex shrink-0 items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-medium text-black hover:bg-zinc-200"
            >
              Explore Cloud <ArrowRight size={15} />
            </a>
            <p className="w-full text-pretty text-lg leading-relaxed text-zinc-400">
              Run agents in parallel without setting up servers or tying up your
              Mac.
            </p>
          </div>
          <div className="cloud-showcase grid items-center gap-6 lg:grid-cols-[1.36fr_1fr] lg:gap-12 xl:gap-16">
            <CloudWindow active={active} />
            <div
              role="group"
              aria-label="Explore LegionCode Cloud"
              className="cloud-options"
            >
              {views.map(({ title, copy, Icon }, index) => {
                const open = active === index;
                return (
                  <div
                    key={title}
                    className="cloud-option border-t border-white/15 last:border-b"
                  >
                    <button
                      className="group flex w-full cursor-pointer items-center gap-3 py-6 text-left text-xl font-medium tracking-tight text-zinc-400 hover:text-zinc-200 aria-expanded:text-white"
                      aria-expanded={open}
                      aria-disabled={open}
                      aria-controls={`cloud-detail-${index}`}
                      onClick={() => select(index)}
                    >
                      <Icon
                        size={19}
                        strokeWidth={1.6}
                        className="shrink-0 text-zinc-500 group-aria-expanded:text-blue-300"
                      />
                      {title}
                      <ChevronRight
                        className="ml-auto shrink-0 text-zinc-500 group-aria-expanded:rotate-90 group-aria-expanded:text-white motion-safe:transition-transform"
                        size={17}
                      />
                    </button>
                    <div
                      className="cloud-copy"
                      id={`cloud-detail-${index}`}
                      aria-hidden={!open}
                    >
                      <div className="overflow-hidden">
                        <p className="max-w-[48ch] pr-2 pb-6 pl-8 text-pretty leading-relaxed text-zinc-400">
                          {copy}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Sandboxes() {
  return (
    <div className="cloud-sandboxes relative mt-5">
      <div className="flex items-center justify-center gap-2 font-mono text-xs text-zinc-300">
        <GitBranch size={14} /> atlas / main
      </div>
      <svg
        aria-hidden="true"
        viewBox="0 0 400 48"
        preserveAspectRatio="none"
        className="cloud-fork h-12 w-full"
      >
        <path
          d="M200 6V12Q200 25 187 25H110Q96 25 96 40V48"
          fill="none"
          stroke="#8ebaff"
          pathLength="1"
          strokeWidth="1.5"
        />
        <path
          d="M200 6V12Q200 25 213 25H290Q304 25 304 40V48"
          fill="none"
          stroke="#bca5ff"
          pathLength="1"
          strokeWidth="1.5"
        />
        <circle cx="200" cy="6" r="3" fill="#eee" />
      </svg>
      <div className="grid grid-cols-2 gap-3">
        {jobs.slice(0, 2).map(({ task, branch }, i) => (
          <div
            key={branch}
            className={
              i
                ? "rounded-xl border border-violet-300/25 bg-violet-400/5 p-3 text-violet-300"
                : "rounded-xl border border-blue-300/25 bg-blue-400/5 p-3 text-blue-300"
            }
          >
            <Box size={20} strokeWidth={1.5} />
            <p className="mt-3 text-xs font-medium text-white sm:text-sm">
              {task}
            </p>
            <p className="mt-2 [overflow-wrap:anywhere] font-mono text-[10px] sm:text-xs">
              {branch}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

const settings = [
  { Icon: FileText, label: "Context", detail: "AGENTS.md · schema.sql" },
  {
    Icon: SlidersHorizontal,
    label: "Environment variables",
    detail: "NODE_ENV · API_URL",
  },
  { Icon: Plug, label: "MCP servers on Desktop", detail: "GitHub · Linear" },
];

export function CloudWindow({ active = 0 }: { active?: number }) {
  return (
    <div
      data-view={active}
      className="cloud-landscape relative isolate flex min-h-[412px] items-end justify-center overflow-clip rounded-2xl px-[6%] pt-28 sm:min-h-[480px]"
    >
      <CloudLandscape />
      <div className="cloud-window relative w-full max-w-[510px] overflow-hidden rounded-t-xl border border-b-0 border-white/20 bg-[#0c0c0e] text-sm shadow-2xl">
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-zinc-900 px-4 py-2">
          <span className="size-2.5 rounded-full bg-[#ff5f57]" />
          <span className="size-2.5 rounded-full bg-[#febc2e]" />
          <span className="size-2.5 rounded-full bg-[#28c840]" />
          <div className="mx-auto flex w-2/3 items-center justify-center gap-1.5 rounded-md bg-black/40 py-1 text-[11px] text-zinc-400 sm:mr-[17%]">
            <LockKeyhole size={11} />
            legioncode.dev/agents
          </div>
        </div>
        <div
          key={active}
          className="cloud-view min-h-[304px] px-4 pt-5 pb-3 sm:px-6"
        >
          <p className="mb-3 font-medium text-white">{views[active].name}</p>
          {active === 1 && <Sandboxes />}
          {active === 2 &&
            settings.map(({ Icon, label, detail }) => (
              <div
                key={label}
                className="cloud-row flex items-center gap-3 border-t border-white/10 py-4"
              >
                <Icon size={17} className="text-zinc-400" />
                <div>
                  <p className="text-[13px] text-white sm:text-sm">{label}</p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-400">
                    {detail}
                  </p>
                </div>
              </div>
            ))}
          {active === 0 &&
            jobs.map(({ Icon, task, branch, status, color }) => (
              <div
                key={branch}
                className="cloud-row flex items-center gap-3 border-t border-white/10 py-4"
              >
                <Icon className={`${color} shrink-0`} size={17} />
                <div>
                  <p className="text-[13px] text-white sm:text-sm">{task}</p>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-400 sm:text-xs">
                    <GitBranch size={12} />
                    {branch}
                  </div>
                </div>
                <span className="ml-auto text-right text-[11px] text-zinc-400 sm:text-xs">
                  {status}
                </span>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
