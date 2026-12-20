import {
  ArrowUpRight,
  Cloud,
  Laptop,
  KeyRound,
  ShieldCheck,
  Box,
} from "lucide-react";
import { providerPaths } from "@legioncode/client-ui/provider-paths";
import { SiClaudecode, SiOpencode } from "react-icons/si";
import CloudWorkflow from "./cloud-workflow";
import { site } from "@/lib/site";

const questions = [
  [
    "Which models can I use?",
    "Connect a provider such as Anthropic, OpenAI or Google in Settings. OpenRouter also offers open-weight models such as DeepSeek and Kimi. The model picker shows what your connection supports.",
    "providers",
    "Compare provider options",
  ],
  [
    "Who pays for the model?",
    "You bring your own API key. Your provider bills usage to that account, including work you run in parallel. Check your spending limits before starting several tasks.",
    "credentials",
    "Connect a key",
  ],
  [
    "Can I approve commands first?",
    "Choose Supervised in Cloud to inspect proposed commands and file edits. Check the working directory and arguments before you allow a command. You can decline it and suggest a narrower change.",
    "permissions",
    "Choose permissions",
  ],
  [
    "Does finishing a task publish my changes?",
    "A completed response leaves you a diff to review. Check which files changed and what the agent ran. Ask for a revision in the same chat before you commit, push or open a pull request.",
    "review",
    "Review a change",
  ],
];

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-6xl px-6 text-zinc-300">
      <section id="integrations" className="scroll-mt-16 py-16 sm:py-24">
        <p className="text-sm text-[#aec5ff]">
          Agent integrations · In development
        </p>
        <h2 className="mt-4 font-display text-4xl tracking-tight text-white sm:text-5xl">
          Bring the agents you already use.
        </h2>
        <p className="mt-5 max-w-2xl leading-7">
          We’re building a shared place to follow commands, approve edits and
          compare patches across four coding agents.
        </p>
        <dl className="mt-10 grid gap-7 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["codex", "Codex", "ChatGPT or OpenAI key"],
            ["claude", "Claude Code", "CLI sign-in or Anthropic key"],
            ["antigravity", "Antigravity", "Google sign-in or Gemini key"],
            ["opencode", "OpenCode", "Your CLI’s provider catalog"],
          ].map(([id, agent, method]) => (
            <div key={id} className="border-t border-white/15 pt-5">
              <dt className="flex items-center gap-3 text-xl font-medium text-white">
                {id === "claude" ? (
                  <SiClaudecode aria-hidden size={28} />
                ) : id === "opencode" ? (
                  <SiOpencode aria-hidden size={28} />
                ) : (
                  <svg
                    aria-hidden
                    viewBox="0 0 24 24"
                    className="size-7"
                    fill="currentColor"
                    fillRule="evenodd"
                  >
                    {providerPaths.get(id)?.map((d) => (
                      <path key={d} d={d} />
                    ))}
                  </svg>
                )}
                {agent}
              </dt>
              <dd className="mt-3 text-sm text-zinc-400">{method}</dd>
            </div>
          ))}
        </dl>
        <a
          className="mt-9 inline-flex items-center gap-1 text-[#aec5ff] hover:underline"
          href="/docs/providers/"
        >
          Use a model provider today <ArrowUpRight size={16} />
        </a>
      </section>
      <CloudWorkflow />
      <section className="grid gap-10 border-y border-white/15 py-16 sm:grid-cols-2 sm:gap-20">
        {[
          {
            Icon: Laptop,
            title: "Work on your Mac",
            copy: "Open a project folder and run commands against your local files. The unsigned Apple silicon preview is for first-time installs only. Read the setup limits before installing.",
            url: site.desktopPreview,
            label: "Read the Mac preview notes",
          },
          {
            Icon: Cloud,
            title: "Work in the browser",
            copy: "Choose a GitHub repository and starting branch. Commands run in a Cloud workspace, so you can try a change without touching unfinished work on your laptop. Access is by invitation.",
            url: "/cloud/",
            label: "Request Cloud access",
          },
        ].map(({ Icon, title, copy, url, label }) => (
          <div key={title}>
            <Icon className="text-[#aec5ff]" size={30} />
            <h2 className="mt-5 font-display text-3xl tracking-tight text-white">
              {title}
            </h2>
            <p className="my-4 leading-7">{copy}</p>
            <a
              href={url}
              className="inline-flex items-center gap-1 text-[#aec5ff] hover:underline"
            >
              {label}
              <ArrowUpRight size={16} />
            </a>
          </div>
        ))}
      </section>
      <section
        id="security"
        className="scroll-mt-16 border-b border-white/15 py-20"
      >
        <p className="text-sm text-[#aec5ff]">Security</p>
        <h2 className="mt-4 font-display text-4xl tracking-tight text-white sm:text-5xl">
          Decide what an agent can touch.
        </h2>
        <div className="mt-10 grid gap-10 md:grid-cols-3">
          {[
            {
              Icon: Box,
              title: "Separate checkouts",
              copy: "Each Cloud task gets its own writable checkout. Two agents can start from the same branch without overwriting each other’s uncommitted work.",
              slug: "execution",
              label: "Cloud isolation",
            },
            {
              Icon: ShieldCheck,
              title: "Command approval",
              copy: "Choose Supervised in Cloud to inspect commands and file edits before they run. Check the path and arguments, then approve or decline the request.",
              slug: "permissions",
              label: "Permission modes",
            },
            {
              Icon: KeyRound,
              title: "Provider keys",
              copy: "Cloud stores keys encrypted on the server and uses them to call your provider. The Desktop development build relies on OS file permissions for its unencrypted local key database.",
              slug: "credentials",
              label: "Storage and rotation",
            },
          ].map(({ Icon, title, copy, slug, label }) => (
            <div key={slug} className="flex flex-col items-start">
              <Icon size={25} className="text-[#aec5ff]" />
              <h3 className="mt-4 text-xl text-white">{title}</h3>
              <p className="mt-3 mb-5 leading-7">{copy}</p>
              <a
                href={`/docs/${slug}/`}
                className="mt-auto inline-flex items-center gap-1 text-[#aec5ff] hover:underline"
              >
                {label}
                <ArrowUpRight size={16} />
              </a>
            </div>
          ))}
        </div>
      </section>
      <section className="grid gap-8 py-20 md:grid-cols-[2fr_3fr]">
        <h2 className="font-display text-4xl tracking-tight text-white">
          Before your first run
        </h2>
        <div>
          {questions.map(([title, copy, slug, label]) => (
            <details key={slug} className="border-b border-white/15 pb-5 mb-5">
              <summary className="cursor-pointer text-lg text-white marker:text-[#aec5ff]">
                {title}
              </summary>
              <p className="my-4 leading-7">{copy}</p>
              <a
                className="text-[#aec5ff] hover:underline"
                href={`/docs/${slug}/`}
              >
                {label} →
              </a>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
