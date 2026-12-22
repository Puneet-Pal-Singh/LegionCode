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

// The landscape lives inside the Cloud illustration, behind the browser window.
function DesktopWallpaperBackground() {
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 720 500"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <filter id="paper">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".53"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <path
          id="fir"
          d="M0 0l-5 14 3-1-6 12 5-2-8 14 8-3-10 16h26L4 34l7 3-8-14 6 2-7-13 4 2Z"
        />
      </defs>
      <path fill="#95adc1" d="M0 0h720v500H0z" />
      <circle className="cloud-sun" fill="#ffefd3" cx="513" cy="105" r="55" />
      <path
        fill="#e6e4d9"
        d="M0 60q52-30 86 8 20-1 33 16 50-11 62 19l120 6H0zm720 11q-26-14-46 4-35-5-47 16l-96 6h189zM0 128h539l-104-6q-18-11-33-5-22-13-27-3l-45 4H0z"
      />
      <g className="cloud-peaks">
        <path
          fill="#738da5"
          d="M0 135l68 34 64-20 20 3 91-55 30 6 36-15 39 21 14-7 89 55 116 21 101-55 52 16v370H0Z"
        />
        <path
          fill="#e5e3da"
          d="M168 142l75-45 30 6 36-15 39 21 14-7 56 35-49-21-4 11-26-13 12 18-38-18-12-14-63 29 13-20Z"
        />
      </g>
      <path
        fill="#526e84"
        d="M0 107l40 12 16 14 27 5 40 30 36 5 8 10 121 24 50-10 139-13 91-34 26-1 126-48v399H0Z"
      />
      <path
        fill="#29465d"
        d="M0 185l50-10 102 33 157 35 198-38 83-21 80-42 50-8v366H0Z"
      />
      <path fill="#132c40" d="M0 192l173 120 379-42 168-100v330H0Z" />
      {Array.from({ length: 83 }, (_, i) => {
        const x = i * 9;
        const y = 170 + Math.min(x, 720 - x) * 0.6 + Math.sin(i * 22) * 16;
        return (
          <use
            key={i}
            href="#fir"
            transform={`translate(${x} ${y}) scale(${1 + Math.cos(i * 53) * 0.35})`}
            fill="#132c40"
          />
        );
      })}
      <path d="M0 0h720v500H0z" filter="url(#paper)" opacity=".26" />
    </svg>
  );
}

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
    title: "Close your laptop. Agents keep working.",
    copy: "Start a task on your Mac. Pick up the same chat in a browser to approve a command, change direction or review the diff.",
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
    <div className="relative mt-5">
      <div className="flex items-center justify-center gap-2 font-mono text-xs text-zinc-300">
        <GitBranch size={14} /> atlas / main
      </div>
      <svg
        aria-hidden="true"
        viewBox="0 0 400 48"
        preserveAspectRatio="none"
        className="h-12 w-full"
      >
        <path
          d="M200 6V12Q200 25 187 25H110Q96 25 96 40V48"
          fill="none"
          stroke="#8ebaff"
          strokeWidth="1.5"
        />
        <path
          d="M200 6V12Q200 25 213 25H290Q304 25 304 40V48"
          fill="none"
          stroke="#bca5ff"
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
            <p className="mt-2 break-all font-mono text-[10px] sm:text-xs">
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
    <div className="cloud-landscape relative isolate flex min-h-[412px] items-end justify-center overflow-clip rounded-2xl px-[6%] pt-28 sm:min-h-[480px]">
      <DesktopWallpaperBackground />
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
                className="flex items-center gap-3 border-t border-white/10 py-4"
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
                className="flex items-center gap-3 border-t border-white/10 py-4"
              >
                <Icon className={`${color} shrink-0`} size={17} />
                <div>
                  <p className="text-[13px] text-white sm:text-sm">{task}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                    <GitBranch size={12} />
                    {branch}
                    <span className="sm:hidden"> / {status}</span>
                  </div>
                </div>
                <span className="ml-auto hidden text-xs text-zinc-400 sm:block">
                  {status}
                </span>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
