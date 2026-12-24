import Image from "next/image";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight } from "lucide-react";

const providers = [
  { name: "OpenAI", icon: "openai" },
  { name: "Anthropic", icon: "claude" },
  { name: "Google Gemini", icon: "gemini" },
  { name: "OpenRouter", icon: "openrouter" },
  { name: "OpenCode", icon: "opencode" },
  { name: "Cloudflare AI", icon: "cloudflare" },
];

export default function ByokSection() {
  return (
    <section
      id="byok"
      className="grid scroll-mt-12 items-center gap-10 border-t border-white/10 pt-16 pb-20 sm:pb-24 lg:grid-cols-[1fr_1.35fr] lg:gap-20 lg:pt-24 lg:pb-28"
    >
      <div>
        <h2 className="text-balance text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          Choose how you spend
        </h2>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-zinc-300">
          Bring your own API keys. Pick a lower-cost model for routine edits and
          save your premium usage for harder problems.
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
          Bring your own keys (BYOK)
        </h3>
        <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-white/10 bg-zinc-800 sm:grid-cols-3">
          {providers.map(({ icon, name }) => (
            <li
              className="flex h-28 flex-col items-center justify-center gap-4 bg-[#0c0c0e] text-sm font-medium text-white sm:h-32"
              key={name}
            >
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
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
