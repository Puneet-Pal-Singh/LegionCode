"use client";

import Image from "next/image";
import LegionCodeMark from "@/components/logo/legioncode-mark";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useState } from "react";

const harnesses = [
  {
    name: "LegionCode",
    icon: "legioncode",
    x: 330,
    y: 176,
    description:
      "Bring an API key and pick a model for each chat. LegionCode reads the files you share, edits code and runs commands with your permissions.",
  },
  {
    name: "Codex",
    icon: "codex",
    x: 164,
    y: 92,
    description:
      "Connect your ChatGPT account to a project, use your Codex CLI sign-in or add an OpenAI API key.",
  },
  {
    name: "Claude Code",
    icon: "claudecode",
    x: 496,
    y: 92,
    description:
      "Sign in through the Claude Code CLI to use your existing plan, or connect an Anthropic API key.",
  },
  {
    name: "Antigravity",
    icon: "antigravity",
    x: 164,
    y: 260,
    description:
      "Sign in with Google through the CLI, or keep a separate profile for your Gemini API key.",
  },
  {
    name: "OpenCode",
    icon: "opencode",
    x: 496,
    y: 260,
    description:
      "Connect the OpenCode CLI and choose a provider from the ones available in your installation.",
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
    <svg
      aria-hidden="true"
      viewBox="0 0 660 368"
      className="harness-board w-full"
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
    <section id="integrations" className="scroll-mt-12 py-16 lg:py-24">
      <div className="mb-10 grid items-end gap-5 lg:grid-cols-2">
        <h2 className="max-w-xl text-balance text-4xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Bring your favourite coding agents
        </h2>
        <p className="max-w-xl text-lg leading-relaxed text-zinc-400 lg:justify-self-end">
          Keep your existing subscriptions. Switch between agents, follow their
          commands and review each change in the same workspace.
        </p>
      </div>
      <div className="grid overflow-clip rounded-2xl border border-white/15 bg-[#0c0d10] lg:grid-cols-[2fr_3fr]">
        <div className="grid grid-cols-2 content-center gap-1 border-b border-white/10 bg-[#09090a] p-3 sm:grid-cols-5 sm:p-4 lg:grid-cols-1 lg:border-r lg:border-b-0 lg:p-7">
          {harnesses.map((item) => (
            <button
              key={item.icon}
              onClick={() => choose(item)}
              aria-pressed={active === item}
              className="flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-3 text-left text-[13px] text-zinc-400 hover:bg-white/5 hover:text-white aria-pressed:bg-white/[.085] aria-pressed:text-white sm:gap-2 sm:px-2 sm:text-sm md:text-base lg:gap-3 lg:px-4 lg:py-3.5 lg:text-lg"
            >
              <HarnessIcon icon={item.icon} size={24} />
              {item.name}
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
            {active.description}
          </p>
        </div>
        <div className="flex flex-col justify-center">
          <HarnessBoard active={active} choose={choose} />
        </div>
      </div>
      <a
        href="/docs/providers/#connect-a-coding-agent"
        className="mt-5 inline-flex items-center gap-1 text-sm text-zinc-300 hover:text-white hover:underline"
      >
        Connect a coding agent <ArrowUpRight size={15} />
      </a>
    </section>
  );
}
