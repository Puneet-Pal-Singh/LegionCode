"use client";

import { useState } from "react";
import Image from "next/image";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight, Check, KeyRound } from "lucide-react";

const providers = [
  {
    name: "OpenAI",
    icon: "openai",
    model: "GPT",
    prompt: "Plan a migration from a single database to regional replicas.",
  },
  {
    name: "Anthropic",
    icon: "claude",
    model: "Claude",
    prompt:
      "Refactor the checkout flow so retries never charge a customer twice.",
  },
  {
    name: "Google Gemini",
    icon: "gemini",
    model: "Gemini",
    prompt: "Trace how a change to the API schema reaches the web client.",
  },
  {
    name: "OpenRouter",
    icon: "openrouter",
    model: "DeepSeek",
    prompt: "Update the CLI examples to use the new flag names.",
  },
  {
    name: "OpenCode Zen",
    icon: "opencode",
    model: "Kimi",
    prompt: "Map the modules involved in restoring a user session.",
  },
  {
    name: "Cloudflare AI",
    icon: "cloudflare",
    model: "Llama",
    prompt: "Add examples for each error code in the API reference.",
  },
];

export default function ByokSection() {
  const [selected, choose] = useState(providers[3]);
  return (
    <section
      id="byok"
      className="grid scroll-mt-12 items-center gap-10 border-t border-white/10 pt-16 pb-20 sm:pb-24 lg:grid-cols-[1fr_1.35fr] lg:gap-20 lg:pt-24 lg:pb-28"
    >
      <div>
        <h2 className="text-balance text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          The right model for every task.
        </h2>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-zinc-300">
          Bring your own API keys (BYOK). Use a lower-cost model for routine
          edits and save your premium usage for harder problems.
        </p>
        <p className="mt-4 leading-relaxed text-zinc-400">
          Run open-weight models like DeepSeek, Kimi and GLM through a provider
          such as OpenRouter. Your provider handles inference and bills you
          directly, with no token markup from LegionCode.
        </p>
        <a
          className="mt-6 inline-flex items-center gap-1 text-sm text-white hover:underline"
          href="/docs/providers/#supported-providers"
        >
          See supported providers <ArrowUpRight size={15} />
        </a>
      </div>
      <div>
        <h3 className="mb-4 text-sm font-medium text-zinc-300">
          Choose a provider to see an example
        </h3>
        <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-t-2xl border border-white/10 bg-zinc-800 sm:grid-cols-3">
          {providers.map((provider) => {
            const { icon, name } = provider;
            return (
              <li key={name}>
                <button
                  type="button"
                  aria-pressed={selected === provider}
                  onClick={() => choose(provider)}
                  className="relative flex h-24 w-full cursor-pointer flex-col items-center justify-center gap-3 bg-[#0c0c0e] text-sm font-medium text-white hover:bg-zinc-900 focus-visible:-outline-offset-4 aria-pressed:bg-[#111c2d] aria-pressed:inset-ring aria-pressed:inset-ring-blue-400/60 sm:h-28"
                >
                  {selected === provider && (
                    <Check
                      size={15}
                      aria-hidden
                      className="absolute top-3 right-3 text-blue-300"
                    />
                  )}
                  {icon === "openai" ? (
                    <AiOutlineOpenAI aria-hidden size={38} />
                  ) : (
                    <Image
                      src={`/brands/${icon}.svg`}
                      width={36}
                      height={36}
                      alt=""
                      unoptimized
                    />
                  )}
                  {name}
                </button>
              </li>
            );
          })}
        </ul>
        <div
          aria-live="polite"
          aria-atomic="true"
          className="rounded-b-2xl border border-t-0 border-white/15 bg-zinc-950 p-5"
        >
          <p className="min-h-12 text-pretty text-[15px] text-zinc-200">
            {selected.prompt}
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-medium text-blue-200">
              {selected.model}{" "}
              <span className="font-normal text-zinc-400">
                via {selected.name}
              </span>
            </span>
            <span className="flex items-center gap-1.5 text-xs text-zinc-400">
              <KeyRound size={13} /> Your API key
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
