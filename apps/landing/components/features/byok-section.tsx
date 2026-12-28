"use client";

import Image from "next/image";
import { useState } from "react";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight, Check, KeyRound } from "lucide-react";

const providers = [
  {
    name: "OpenRouter",
    icon: "openrouter",
    detail: "Use one OpenRouter key to choose between DeepSeek, Kimi and GLM.",
  },
  {
    name: "OpenAI",
    icon: "openai",
    detail:
      "Use an OpenAI API key for GPT models. API usage is billed separately from ChatGPT.",
  },
  {
    name: "Anthropic",
    icon: "claude",
    detail:
      "Use an Anthropic API key for Claude models such as Sonnet and Opus.",
  },
  {
    name: "Google Gemini",
    icon: "gemini",
    detail: "Use a Gemini API key to choose between Flash and Pro models.",
  },
  {
    name: "OpenCode Zen",
    icon: "opencode",
    detail:
      "Use a Zen key to access the OpenCode model catalog directly from LegionCode.",
  },
  {
    name: "Cloudflare AI",
    icon: "cloudflare",
    detail:
      "Use a Cloudflare API token with Workers AI access to run models on Cloudflare.",
  },
];

export default function ByokSection() {
  const [selected, setSelected] = useState(providers[0]);

  return (
    <section
      id="byok"
      className="grid scroll-mt-16 items-center gap-7 border-t border-white/10 py-14 sm:gap-10 sm:py-20 lg:grid-cols-[1fr_1.35fr] lg:gap-20 lg:pt-24 lg:pb-28"
    >
      <div>
        <h2 className="text-balance text-3xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          Bring your own keys.{" "}
          <span className="block">Pay provider rates.</span>
        </h2>
        <p className="mt-4 max-w-lg text-pretty leading-relaxed text-zinc-300 sm:mt-6 sm:text-lg">
          Connect your API keys (BYOK) and choose a model for each chat. Your
          provider bills you directly. LegionCode adds no token markup.
        </p>
        <p className="mt-4 text-pretty leading-relaxed text-zinc-400">
          Pick a lower-cost model for everyday edits or a reasoning model for a
          complex refactor.
        </p>
        <a
          className="mt-5 inline-flex items-center gap-1 text-sm text-white hover:underline sm:mt-6"
          href="/docs/providers/#supported-providers"
        >
          See all providers <ArrowUpRight size={15} />
        </a>
      </div>
      <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#0c0c0e]">
        <div
          role="group"
          aria-label="Explore API key providers"
          className="grid grid-cols-2 gap-px bg-zinc-800 sm:grid-cols-3"
        >
          {providers.map((provider) => (
            <button
              key={provider.icon}
              type="button"
              aria-pressed={selected === provider}
              onClick={() => setSelected(provider)}
              className="relative flex min-h-16 cursor-pointer items-center justify-center gap-2 bg-[#0c0c0e] px-1 text-xs font-medium text-zinc-300 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-300 aria-pressed:bg-[#131b28] aria-pressed:text-white sm:min-h-28 sm:flex-col sm:gap-3 sm:text-sm"
            >
              {provider.icon === "openai" ? (
                <AiOutlineOpenAI aria-hidden className="size-5 sm:size-9" />
              ) : (
                <Image
                  src={`/brands/${provider.icon}.svg`}
                  width={36}
                  height={36}
                  className="size-5 sm:size-9"
                  alt=""
                  unoptimized
                />
              )}
              {provider.name}
              {selected === provider && (
                <Check
                  aria-hidden
                  className="absolute top-1 right-1 size-3 text-blue-300 sm:top-3 sm:right-3 sm:size-4"
                />
              )}
            </button>
          ))}
        </div>
        <p
          aria-live="polite"
          className="flex min-h-24 items-start gap-3 border-t border-white/10 p-4 text-sm leading-relaxed text-zinc-300 sm:min-h-20 sm:p-5"
        >
          <KeyRound
            aria-hidden
            className="mt-1 size-4 shrink-0 text-blue-300"
          />
          {selected.detail}
        </p>
      </div>
    </section>
  );
}
