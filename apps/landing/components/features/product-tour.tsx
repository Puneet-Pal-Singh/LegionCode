import { ArrowUpRight, Cloud, Laptop } from "lucide-react";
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
      <section className="grid gap-8 py-16 md:grid-cols-2 sm:py-24">
        <div>
          <h2 className="font-display text-4xl tracking-tight text-white sm:text-5xl">
            Keep the agents you already use.
          </h2>
          <p className="mt-6 leading-7">
            In the open-source development build, connect a coding agent through
            its CLI or choose a model directly with a provider key. Use the same
            workspace to follow commands, approve edits and compare diffs.
          </p>
          <a
            href="/docs/providers/"
            className="mt-6 inline-flex items-center gap-1 text-[#aec5ff] hover:underline"
          >
            Connect an agent <ArrowUpRight size={16} />
          </a>
        </div>
        <dl>
          {[
            ["Codex", "ChatGPT, CLI or OpenAI key"],
            ["Claude Code", "CLI or Anthropic key"],
            ["OpenCode", "Installed provider catalog"],
            ["Antigravity", "Google sign-in or Gemini key"],
          ].map(([agent, method]) => (
            <div
              key={agent}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 py-5"
            >
              <dt className="text-xl font-medium text-white">{agent}</dt>
              <dd className="text-sm text-zinc-400">{method}</dd>
            </div>
          ))}
        </dl>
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
