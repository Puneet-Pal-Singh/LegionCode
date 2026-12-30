"use client";

import Image from "next/image";
import { useState } from "react";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight, ChevronRight, KeyRound } from "lucide-react";

const providers = [
  {
    name: "OpenRouter",
    icon: "openrouter",
    models: ["DeepSeek", "Kimi", "GLM"],
  },
  { name: "OpenAI", icon: "openai", models: ["GPT", "GPT mini", "GPT nano"] },
  {
    name: "Anthropic",
    icon: "claude",
    models: ["Claude Opus", "Claude Sonnet", "Claude Haiku"],
  },
  {
    name: "Google Gemini",
    icon: "gemini",
    models: ["Gemini Pro", "Gemini Flash", "Gemini Flash-Lite"],
  },
  {
    name: "OpenCode Zen",
    icon: "opencode",
    models: ["Kimi", "DeepSeek", "Qwen"],
  },
  {
    name: "Cloudflare AI",
    icon: "cloudflare",
    models: ["Llama", "Qwen", "DeepSeek"],
    credential: "Workers AI token",
  },
];

export default function ByokSection() {
  const [selected, setSelected] = useState(providers[0]);

  return (
    <section
      id="byok"
      className="grid scroll-mt-16 items-center gap-7 border-t border-white/10 py-14 sm:gap-10 sm:py-20 lg:grid-cols-[1fr_1.35fr] lg:gap-16 lg:pt-24 lg:pb-28"
    >
      <div>
        <h2 className="text-balance text-3xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Choose your model. <span className="block">Control your costs.</span>
        </h2>
        <p className="mt-4 max-w-lg text-pretty leading-relaxed text-zinc-300 sm:mt-6 sm:text-lg">
          Use DeepSeek, Kimi or GLM alongside Claude and GPT. Pick a model for
          each chat without changing how you review code.
        </p>
        <p className="mt-4 max-w-lg text-pretty leading-relaxed text-zinc-400">
          Bring your own API keys (BYOK) and pay your provider directly.
          LegionCode adds no token markup.
        </p>
        <a
          className="mt-5 inline-flex items-center gap-1 text-sm text-white hover:underline sm:mt-6"
          href="/docs/providers/#supported-providers"
        >
          See all providers <ArrowUpRight size={15} />
        </a>
      </div>
      <div className="grid overflow-hidden rounded-2xl border border-white/15 bg-[#0c0c0e] sm:grid-cols-[minmax(195px,38%)_1fr]">
        <div
          role="group"
          aria-label="Explore model providers"
          className="grid grid-cols-6 gap-1 border-b border-white/10 bg-[#09090a] p-2 sm:grid-cols-1 sm:border-r sm:border-b-0 sm:p-4"
        >
          {providers.map((provider) => (
            <button
              key={provider.icon}
              type="button"
              aria-label={provider.name}
              title={provider.name}
              aria-pressed={selected === provider}
              onClick={() => setSelected(provider)}
              className="flex min-h-11 cursor-pointer items-center justify-center gap-3 rounded-lg text-sm text-zinc-400 transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-blue-300 aria-pressed:bg-white/10 aria-pressed:text-white sm:justify-start sm:px-3"
            >
              {provider.icon === "openai" ? (
                <AiOutlineOpenAI aria-hidden className="size-5 text-white" />
              ) : (
                <Image
                  src={`/brands/${provider.icon}.svg`}
                  width={20}
                  height={20}
                  alt=""
                  unoptimized
                />
              )}
              <span className="hidden sm:inline">{provider.name}</span>
              {selected === provider && (
                <ChevronRight
                  aria-hidden
                  className="ml-auto hidden size-4 text-zinc-400 sm:block"
                />
              )}
            </button>
          ))}
        </div>
        <div
          aria-live="polite"
          aria-atomic="true"
          className="flex flex-col justify-center p-5 sm:p-7 xl:px-10"
        >
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-lg border border-blue-300/25 bg-blue-400/10 text-blue-300">
              <KeyRound aria-hidden size={17} />
            </span>
            <div>
              <p className="font-medium text-white">{selected.name}</p>
              <p className="text-xs text-zinc-400">
                {selected.credential ?? "API key"}
              </p>
            </div>
          </div>
          <ul
            key={selected.icon}
            aria-label="Example models"
            className="ml-[17px] text-sm text-zinc-100"
          >
            {selected.models.map((model) => (
              <li
                key={model}
                className="relative flex items-center pt-3 pl-7 before:absolute before:top-0 before:bottom-[calc(50%-6px)] before:left-0 before:w-7 before:rounded-bl-xl before:border-b before:border-l before:border-blue-300/50 after:absolute after:bottom-0 after:left-0 after:h-1/2 after:border-l after:border-blue-300/50 last:after:hidden"
              >
                <span className="w-full rounded-lg border border-white/10 bg-white/[.035] px-4 py-2.5">
                  {model}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-5 text-xs leading-relaxed text-zinc-400">
            Model availability varies by account and region.
          </p>
        </div>
      </div>
    </section>
  );
}
