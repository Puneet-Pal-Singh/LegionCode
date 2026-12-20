import {
  SiAnthropic,
  SiCloudflare,
  SiGooglegemini,
  SiOpencode,
  SiOpenrouter,
} from "react-icons/si";
import { AiOutlineOpenAI } from "react-icons/ai";
import { ArrowUpRight } from "lucide-react";

const providers = [
  { name: "OpenAI", Icon: AiOutlineOpenAI },
  { name: "Anthropic", Icon: SiAnthropic },
  { name: "Gemini", Icon: SiGooglegemini },
  { name: "OpenRouter", Icon: SiOpenrouter },
  { name: "OpenCode", Icon: SiOpencode },
  { name: "Cloudflare AI", Icon: SiCloudflare },
];

export default function ByokSection() {
  return (
    <section
      id="byok"
      className="grid items-center gap-10 border-t border-white/10 py-16 lg:grid-cols-[1fr_1.35fr] lg:gap-20 lg:py-28"
    >
      <div>
        <h2 className="text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          Bring your own keys
        </h2>
        <p className="mt-6 max-w-lg text-lg leading-relaxed text-zinc-300">
          Use Claude for a code review, GPT for a migration, or an open model
          like Kimi through OpenRouter. Choose a model for each task.
        </p>
        <p className="mt-4 leading-relaxed text-zinc-400">
          Your provider bills you directly. LegionCode adds no markup to token
          usage.
        </p>
        <a
          className="mt-6 inline-flex items-center gap-1 text-sm text-white hover:underline"
          href="/docs/providers/"
        >
          All providers <ArrowUpRight size={15} />
        </a>
      </div>
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-white/10 bg-zinc-800 sm:grid-cols-3">
        {providers.map(({ Icon, name }) => (
          <li
            className="flex h-32 flex-col items-center justify-center gap-3 bg-zinc-950 text-sm font-medium text-white sm:h-40"
            key={name}
          >
            <Icon aria-hidden size={32} />
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}
