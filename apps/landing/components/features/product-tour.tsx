import { Plus } from "lucide-react";
import Worktrees from "./worktrees";
import Security from "./security";
import Harnesses from "./harnesses";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";

const questions = [
  {
    title: "Why use LegionCode?",
    copy: "Use Claude Code, Codex and LegionCode’s own agent in one workspace. Run tasks in parallel, see which agents need your input and review their changes before you merge.",
    href: "#integrations",
    label: "Explore coding agents",
    order: "max-lg:-order-2",
  },
  {
    title: "What does LegionCode cost?",
    copy: "Desktop is free and open source. You pay your provider for your subscription or API usage. Cloud is invite-only, and we haven’t announced Cloud pricing yet.",
    href: "/pricing/",
    label: "See pricing",
  },
  {
    title: "Which coding agents does LegionCode support?",
    copy: "Desktop supports LegionCode’s built-in agent and connections to Claude Code, Codex, OpenCode and Antigravity. Check Coding agents in Settings for the connections available in your version.",
    href: "/docs/providers/#connect-a-coding-agent",
    label: "Connect a coding agent",
  },
  {
    title: "Can I use my ChatGPT or Claude subscription?",
    copy: "If your plan includes Codex or Claude Code, sign in with the account you already use for that agent. Your plan’s limits still apply. Providers bill API usage separately.",
    href: "/docs/providers/#supported-providers",
    label: "See supported providers",
  },
  {
    title: "Can I run DeepSeek, Kimi or GLM?",
    copy: "Yes. Connect a provider such as OpenRouter and choose an open-weight model for each chat. The provider runs the model even when the agent edits files on your Mac.",
    href: "/docs/providers/#choosing-a-model",
    label: "Choose a model",
  },
  {
    title: "Can I give multiple agents the same prompt?",
    copy: "Yes. To compare implementations, send the same prompt in separate chats. Give each chat its own Git worktree on your Mac or sandbox in Cloud. We’re also developing a way to ask several models to review one prompt in the same chat.",
    href: "/docs/parallel-tasks/#use-git-worktrees-on-your-mac",
    label: "Set up Git worktrees",
  },
  {
    title: "Should I run tasks on my Mac or in the cloud?",
    copy: "Use Desktop to work with local files and tools on your Mac. Choose Cloud for tasks that need to keep running with your laptop closed. A task can still pause for approval or stop at a usage limit.",
    href: "/cloud/",
    label: "Explore Cloud",
    order: "max-lg:-order-1",
  },
  {
    title: "Can I review work from my phone?",
    copy: "Yes. Open LegionCode Cloud in your mobile browser to check progress, approve commands and review diffs. Continue the same chat on your Mac.",
    href: "/cloud/#access",
    label: "Get Cloud access",
    order: "max-lg:-order-1",
  },
  {
    title: "Where do my code and API keys go?",
    copy: "Your model provider receives the context you send, including any source code in it. Cloud checks out your repository in a sandbox and encrypts keys at rest. Desktop stores keys in an unencrypted local database protected by macOS file permissions.",
    href: "/docs/credentials/",
    label: "How LegionCode handles API keys",
  },
];

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-[1376px] px-5 sm:px-8">
      <Harnesses />
      <CloudSection />
      <ByokSection />
      <Worktrees />
      <Security />
      <section
        id="faq"
        aria-labelledby="faq-title"
        className="grid scroll-mt-16 gap-6 py-14 sm:gap-10 sm:py-20 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-24"
      >
        <div>
          <h2
            id="faq-title"
            className="text-3xl font-medium leading-[1.05] tracking-[-0.05em] text-white sm:text-5xl"
          >
            Frequently asked questions
          </h2>
          <a
            href="/pricing/"
            className="mt-4 inline-block text-sm hover:underline"
          >
            Compare Desktop and Cloud →
          </a>
        </div>
        <div className="flex flex-col [reading-flow:flex-visual]">
          {questions.map(({ title, copy, href, label, order }, index) => (
            <details
              key={title}
              open={index === 0}
              className={`group border-b border-white/15 ${order ?? ""}`}
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-4 text-base sm:py-5 sm:text-lg font-medium tracking-tight text-pretty group-first:pt-1 text-white [&::-webkit-details-marker]:hidden">
                {title}
                <Plus
                  size={18}
                  className="shrink-0 text-zinc-400 group-open:rotate-45"
                />
              </summary>
              <p className="-mt-1 max-w-2xl sm:-mt-2 leading-relaxed text-zinc-400">
                {copy}
              </p>
              <a
                href={href}
                className="mt-3 mb-5 inline-block text-sm text-white hover:underline"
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
