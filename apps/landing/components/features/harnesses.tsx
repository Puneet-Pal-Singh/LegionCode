"use client";

import Image from "next/image";
import LegionCodeMark from "@/components/logo/legioncode-mark";
import { ArrowUpRight, Check, ChevronRight, GitBranch } from "lucide-react";
import { useState } from "react";

const harnesses = [
  {
    name: "LegionCode",
    file: "src/checkout/retry.ts",
    result: "1 charge in 2 attempts",
    icon: "legioncode",
    x: 390,
    y: 108,
    branch: "fix/duplicate-charge",
    task: "Replay a timed-out checkout. Trace the duplicate charge, patch the retry handler and verify that two attempts produce one payment.",
  },
  {
    name: "Codex",
    file: "db/traffic.sql",
    result: "All 3 ranges match",
    icon: "codex",
    x: 130,
    y: 108,
    branch: "feat/traffic",
    task: "Build a regional traffic explorer. Aggregate events in ClickHouse and check each time range against the raw logs.",
  },
  {
    name: "Claude Code",
    file: "db/audit.sql",
    result: "Backfill complete",
    icon: "claudecode",
    x: 650,
    y: 108,
    branch: "db/partition-events",
    task: "Move the audit log to monthly partitions. Keep writes online during the backfill and stop before cutover.",
  },
  {
    name: "Antigravity",
    file: "src/events/stream.ts",
    result: "Timelines match",
    icon: "antigravity",
    x: 260,
    y: 198,
    branch: "fix/reconnect",
    task: "Reproduce the missing events in two browser sessions. Take one offline, reconnect, and compare both timelines.",
  },
  {
    name: "OpenCode",
    file: "src/edge/route.ts",
    result: "All writes on primary",
    icon: "opencode",
    x: 520,
    y: 198,
    branch: "edge/failover",
    task: "Replay the Frankfurt outage. Route reads to a healthy replica while keeping all writes on the primary.",
  },
  {
    name: "Pi",
    file: "tools/replay.ts",
    result: "Resumed at event 521",
    icon: "pi",
    x: 130,
    y: 288,
    branch: "feat/replay",
    task: "Write a replay tool for the incident stream. Let me pause at an event ID and resume from the same cursor.",
  },
  {
    name: "Cursor",
    file: "src/trace/view.tsx",
    result: "Filters preserved",
    icon: "cursor",
    x: 390,
    y: 288,
    branch: "feat/trace-view",
    task: "Connect the latency chart to the trace viewer. Preserve the selected region and time range when I open a trace.",
  },
  {
    name: "Amp",
    file: "workers/delivery.ts",
    result: "Duplicate skipped",
    icon: "amp",
    x: 650,
    y: 288,
    branch: "fix/redelivery",
    task: "Trace a duplicate charge through the webhook workers. Make retries safe even if the original worker crashes.",
  },
];

function HarnessIcon({ icon, size }: { icon: string; size: number }) {
  if (icon === "legioncode")
    return <LegionCodeMark className="size-[1.25em] text-white" />;
  return (
    <Image
      src={`/brands/${icon}.svg`}
      width={size}
      height={size}
      className="size-[1.25em]"
      alt=""
      unoptimized
    />
  );
}

// Paint the back row first so a raised key sits in front of its neighbors.
const board = [...harnesses].sort((a, b) => a.y - b.y);

type Harness = (typeof harnesses)[number];

function HarnessBoard({
  active,
  choose,
}: {
  active: Harness;
  choose: (item: Harness) => void;
}) {
  return (
    <svg aria-hidden="true" viewBox="0 0 780 390" className="harness-board w-full">
      <defs>
        <pattern
          id="board-traces"
          width="52"
          height="30"
          patternUnits="userSpaceOnUse"
        >
          <path d="M0 0L52 30M52 0L0 30" stroke="#26292f" strokeWidth=".8" />
          <circle cx="26" cy="15" r="1.3" fill="#4c525d" />
        </pattern>
        <rect
          id="cap"
          x="-53"
          y="-53"
          width="106"
          height="106"
          rx="9"
          transform="matrix(1 .57 -1 .57 0 0)"
        />
      </defs>
      <path d="M0 0H780V390H0Z" fill="url(#board-traces)" />
      {board.map((item, index) => {
        const selected = item === active;
        return (
          <g
            key={item.name}
            style={{ "--drop": `${index * 4}vh` } as React.CSSProperties}
            transform={`translate(${item.x} ${item.y})`}
            className="group cursor-pointer"
            onClick={() => choose(item)}
          >
            <use
              href="#cap"
              y="28"
              fill="#030406"
              stroke={selected ? "#669bff" : "#44474b"}
              strokeWidth="2"
            />
            <use href="#cap" y="23" fill={selected ? "#598fff" : "#25272b"} />
            <g
              className="harness-key motion-safe:transition-transform motion-safe:duration-300"
              style={{ transform: selected ? "translateY(-14px)" : undefined }}
            >
              <path
                d="M-101 0v21q0 4 6 8l86 49q9 5 18 0l86-49q6-4 6-8V0Z"
                fill="#050507"
              />
              <path d="M-101 0v21q0 4 6 8l86 49q4 2 9 2V0Z" fill="#16171a" />
              {Array.from({ length: 5 }, (_, i) => (
                <path
                  key={i}
                  d={`M${-84 + i * 9} ${24 + i * 5.13}l7 4`}
                  stroke={selected ? "#a8ceff" : "#65686b"}
                  strokeWidth="3"
                />
              ))}
              <use href="#cap" y="3" fill="#34363a" />
              <use
                href="#cap"
                fill={selected ? "#202b3f" : "#202125"}
                stroke={selected ? "#8cb4ff" : "#48494e"}
                strokeWidth="1.4"
                className="group-hover:stroke-zinc-400"
              />
              <use
                href="#cap"
                transform="scale(.91)"
                fill="none"
                stroke={selected ? "#385484" : "#2e3034"}
              />
              <g transform="matrix(1 .57 -1 .57 0 0) translate(-22 -22)">
                {item.icon === "legioncode" ? (
                  <LegionCodeMark
                    width={44}
                    height={44}
                    className="text-white"
                  />
                ) : (
                  <image
                    href={`/brands/${item.icon}.svg`}
                    width="44"
                    height="44"
                  />
                )}
              </g>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

export default function Harnesses() {
  const [active, choose] = useState(harnesses[0]);
  return (
    <section id="integrations" className="scroll-mt-12 py-16 lg:py-28">
      <div className="mb-10 grid items-end gap-5 lg:grid-cols-2">
        <h2 className="max-w-xl text-balance text-4xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Choose your coding harness
        </h2>
        <p className="max-w-xl text-lg leading-relaxed text-zinc-400 lg:justify-self-end">
          Start with LegionCode’s built-in harness or connect the agent you
          already use. Steer it as it works, approve commands and review the
          diff in the same chat.
        </p>
      </div>
      <div className="grid overflow-clip rounded-2xl border border-white/15 bg-[#0c0d10] lg:grid-cols-[1fr_2fr]">
        <div className="grid grid-cols-2 content-center gap-1 border-b border-white/10 bg-[#09090a] p-3 sm:grid-cols-4 sm:p-4 lg:grid-cols-1 lg:border-r lg:border-b-0 lg:p-7">
          {harnesses.map((item) => (
            <button
              key={item.icon}
              onClick={() => choose(item)}
              aria-pressed={active === item}
              className="flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-3 text-left text-[13px] text-zinc-400 hover:bg-white/5 hover:text-white aria-pressed:bg-white/[.085] aria-pressed:text-white sm:gap-2 sm:px-2 sm:text-sm md:text-base lg:gap-3 lg:px-4 lg:py-3.5 lg:text-lg"
            >
              <HarnessIcon icon={item.icon} size={24} />
              {item.name}
              {item.icon === "legioncode" && (
                <span className="hidden text-xs text-zinc-400 lg:inline">
                  Built in
                </span>
              )}
              {active === item && (
                <ChevronRight
                  className="ml-auto hidden text-zinc-400 lg:block"
                  size={16}
                />
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-col justify-center">
          <HarnessBoard active={active} choose={choose} />
          <div
            aria-live="polite"
            className="mx-4 mb-5 min-h-52 rounded-xl border border-white/15 bg-[#101114] p-4 sm:mx-auto sm:mb-8 sm:min-h-44 sm:w-[84%] sm:px-6"
          >
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <HarnessIcon icon={active.icon} size={19} />
                {active.name}
              </span>
              <span className="flex items-center gap-1 sm:ml-auto font-mono text-[11px] text-zinc-400">
                <GitBranch size={13} />
                {active.branch}
              </span>
            </div>
            <p className="text-sm leading-relaxed text-zinc-300 sm:text-[15px]">
              {active.task}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/10 pt-3 font-mono text-xs">
              <span className="text-zinc-400">{active.file}</span>
              <span className="inline-flex items-center gap-1.5 text-emerald-400 sm:ml-auto">
                <Check size={14} /> {active.result}
              </span>
            </div>
          </div>
        </div>
      </div>
      <a
        href="/docs/providers/#connect-a-coding-agent"
        className="mt-5 inline-flex items-center gap-1 text-sm text-zinc-300 hover:text-white hover:underline"
      >
        Set up a coding harness <ArrowUpRight size={15} />
      </a>
    </section>
  );
}
