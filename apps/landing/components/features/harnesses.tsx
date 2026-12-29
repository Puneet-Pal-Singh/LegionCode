"use client";

import Image from "next/image";
import { agentIconSrc } from "@/lib/agent-icon";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useState } from "react";

const harnesses = [
  {
    name: "LegionCode",
    x: 330,
    y: 176,
    description:
      "Use DeepSeek, Kimi or GLM through your preferred provider. Choose a model for each chat and keep the same tools, permissions and code review workflow.",
  },
  {
    name: "Codex",
    x: 164,
    y: 92,
    description:
      "Connect your ChatGPT account to a project, use your Codex CLI sign-in or add an OpenAI API key.",
  },
  {
    name: "Claude Code",
    x: 496,
    y: 92,
    description:
      "Sign in through the Claude Code CLI to use your existing plan, or connect an Anthropic API key.",
  },
  {
    name: "Antigravity",
    x: 164,
    y: 260,
    description:
      "Sign in with Google through the CLI, or keep a separate profile for your Gemini API key.",
  },
  {
    name: "OpenCode",
    x: 496,
    y: 260,
    description:
      "Connect the OpenCode CLI and choose a provider from the ones available in your installation.",
  },
];

function HarnessIcon({ name }: { name: string }) {
  return (
    <Image
      src={agentIconSrc(name)}
      width={24}
      height={24}
      className={
        name === "LegionCode"
          ? "-mx-[0.15em] size-[1.55em] shrink-0"
          : "size-[1.25em] shrink-0"
      }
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
    <svg
      aria-hidden="true"
      viewBox="0 0 660 368"
      className="harness-board w-full max-lg:max-w-[620px] max-lg:[mask-image:radial-gradient(ellipse_66%_67%_at_center,black_55%,transparent_92%)]"
    >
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
                <image href={agentIconSrc(item.name)} width="44" height="44" />
              </g>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

function BuildAndReview({ builder }: { builder: Harness }) {
  const reviewers = harnesses
    .filter((item) => item !== builder && item.name !== "LegionCode")
    .slice(0, 2);
  return (
    <figure
      aria-label="Example build and review workflow"
      aria-live="polite"
      className="mx-2 mt-5 grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-white/10 py-4 text-[13px] text-white sm:text-sm lg:mx-8 lg:mt-0 lg:gap-6 lg:py-6"
    >
      <div className="justify-self-center">
        <p className="mb-2 text-xs text-zinc-400">Build</p>
        <p className="flex items-center gap-2 font-medium">
          <HarnessIcon name={builder.name} />
          {builder.name}
        </p>
      </div>
      <svg
        viewBox="0 0 72 40"
        fill="none"
        aria-hidden="true"
        className="w-8 text-blue-300 sm:w-16"
      >
        <path
          d="M4 20H22C38 20 34 5 50 5H68M22 20C38 20 34 35 50 35H68"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <circle cx="4" cy="20" r="3" fill="currentColor" />
        <circle cx="68" cy="5" r="3" fill="currentColor" />
        <circle cx="68" cy="35" r="3" fill="currentColor" />
      </svg>
      <div className="justify-self-center">
        <p className="mb-2 text-xs text-zinc-400">Review in parallel</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-4">
          {reviewers.map(({ name }) => (
            <span
              key={name}
              className="flex items-center gap-2 font-medium whitespace-nowrap"
            >
              <HarnessIcon name={name} />
              {name}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

export default function Harnesses() {
  const [active, choose] = useState(harnesses[0]);
  return (
    <section className="flex flex-col md:pt-16 lg:py-24">
      <div
        id="integrations"
        className="mb-7 grid scroll-mt-20 items-end gap-4 max-lg:border-t max-lg:border-white/10 max-lg:pt-10 sm:max-lg:pt-14 lg:mb-10 lg:grid-cols-2 lg:gap-5"
      >
        <h2 className="max-w-xl text-balance text-3xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Multiple coding agents. One chat.
        </h2>
        <p className="max-w-xl text-base leading-relaxed text-zinc-400 sm:text-lg lg:justify-self-end">
          Switch agents in the same chat. Ask several models to review the same
          prompt, or let one agent build the change and others review the diff.
        </p>
      </div>
      <div className="contents lg:grid lg:grid-cols-[2fr_3fr] lg:overflow-clip lg:rounded-2xl lg:border lg:border-white/15 lg:bg-[#0c0d10]">
        <div className="grid grid-cols-5 content-center gap-1 border-white/10 max-lg:rounded-2xl max-lg:border bg-[#09090a] p-3 sm:p-4 lg:row-span-2 lg:grid-cols-1 lg:border-r lg:p-7">
          {harnesses.map((item) => (
            <button
              key={item.name}
              onClick={() => choose(item)}
              aria-pressed={active === item}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1.5 py-3 text-left text-base lg:justify-start text-zinc-400 hover:bg-white/5 hover:text-white aria-pressed:bg-white/[.085] aria-pressed:text-white sm:gap-2 sm:px-2 lg:gap-3 lg:px-4 lg:py-3.5 lg:text-lg"
            >
              <HarnessIcon name={item.name} />
              <span className="max-lg:sr-only">{item.name}</span>
              {active === item && (
                <ChevronRight
                  className="ml-auto hidden text-zinc-400 lg:block"
                  size={16}
                />
              )}
            </button>
          ))}
          <p
            className="col-span-full mx-2 mt-4 border-t border-white/10 pt-5 text-sm leading-relaxed text-zinc-400 lg:mx-4 lg:min-h-28 lg:text-[15px]"
            aria-live="polite"
          >
            <span className="mb-1 block text-base font-medium text-white lg:hidden">
              {active.name}
            </span>
            {active.description}
          </p>
        </div>
        <div className="flex flex-col justify-center max-lg:order-first max-lg:mb-7 sm:max-lg:mb-10 max-lg:-mx-5 max-lg:items-center sm:max-lg:-mx-8">
          <HarnessBoard active={active} choose={choose} />
        </div>
        <BuildAndReview builder={active} />
      </div>
      <a
        href="/docs/providers/#connect-a-coding-agent"
        className="mt-5 inline-flex self-start max-lg:mb-12 sm:max-lg:mb-14 items-center gap-1 text-sm text-zinc-300 hover:text-white hover:underline"
      >
        Connect a coding agent <ArrowUpRight size={15} />
      </a>
    </section>
  );
}
