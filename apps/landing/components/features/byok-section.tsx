import Image from "next/image";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight } from "lucide-react";

const providers = [
  { name: "OpenAI", icon: "openai" },
  { name: "Anthropic", icon: "claude" },
  { name: "Google Gemini", icon: "gemini" },
  { name: "OpenRouter", icon: "openrouter" },
  { name: "Groq", icon: "groq" },
  { name: "Cloudflare AI", icon: "cloudflare" },
];

export default function ByokSection() {
  return (
    <section
      id="byok"
      className="grid scroll-mt-12 items-center gap-10 border-t border-white/10 py-16 lg:grid-cols-[1fr_1.35fr] lg:gap-20 lg:py-28"
    >
      <div>
        <h2 className="text-balance text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          Bring your own API keys
        </h2>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-zinc-300">
          Connect your model providers once. Pick a model for each chat, from a
          quick code review to a migration across services.
        </p>
        <p className="mt-4 leading-relaxed text-zinc-400">
          Your provider bills you directly. LegionCode adds no markup to token
          usage.
        </p>
        <a
          className="mt-6 inline-flex items-center gap-1 text-sm text-white hover:underline"
          href="/docs/providers/#supported-providers"
        >
          See all model providers <ArrowUpRight size={15} />
        </a>
      </div>
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-white/10 bg-zinc-800 sm:grid-cols-3">
        {providers.map(({ icon, name }) => (
          <li
            className="flex h-32 flex-col items-center justify-center gap-4 bg-[#0c0c0e] text-sm font-medium text-white sm:h-40"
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
    </section>
  );
}
