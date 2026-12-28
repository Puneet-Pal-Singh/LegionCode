import { Plus } from "lucide-react";
import Worktrees from "./worktrees";
import Security from "./security";
import Harnesses from "./harnesses";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";

const questions = [
  {
    title: "Why use LegionCode if I already have Claude Code or Codex?",
    copy: "Keep the agents you know and run them side by side. Ask Claude Code to build a feature while Codex writes tests on another branch. You can follow both chats, inspect commands and review each diff in one workspace.",
    href: "#integrations",
    label: "Explore coding agents",
    order: "max-lg:-order-2",
  },
  {
    title: "Is LegionCode free?",
    copy: "Desktop is free and open source. You can use it without a Cloud account. Your provider bills you directly for API usage, with no markup from LegionCode. Cloud is invite-only, and we haven’t announced pricing yet.",
    href: "/pricing/",
    label: "See pricing",
  },
  {
    title: "Which coding agents can I use?",
    copy: "LegionCode has its own built-in agent. You can also connect Codex, Claude Code, Antigravity and OpenCode. Open Settings → Coding agents to see which connections your build supports.",
    href: "/docs/providers/#connect-a-coding-agent",
    label: "Connect a coding agent",
  },
  {
    title: "Can I bring my existing subscriptions and API keys?",
    copy: "Yes. Sign in to Codex with ChatGPT or use your Claude Code account where supported. Your plan limits still apply. For direct model access, add your API key in Settings → Providers.",
    href: "/docs/providers/#supported-providers",
    label: "See supported providers",
  },
  {
    title: "Can I use open-weight models like DeepSeek, Kimi and GLM?",
    copy: "Yes. Connect a provider such as OpenRouter, then choose an available model in a LegionCode chat. The provider runs the model, even when the agent runs commands on your Mac.",
    href: "/docs/providers/#choosing-a-model",
    label: "Choose a model",
  },
  {
    title: "How do multiple agents work on the same repository?",
    copy: "On your Mac, give each chat its own Git worktree. In Cloud, each task gets a separate copy of the repository in an isolated sandbox. Agents can edit the same files independently. Review overlapping changes before you merge.",
    href: "/docs/parallel-tasks/#use-git-worktrees-on-your-mac",
    label: "Set up Git worktrees",
  },
  {
    title: "What’s the difference between Desktop and Cloud?",
    copy: "Desktop runs local tasks on your Mac, so it needs to stay awake. Cloud tasks keep running when you close your laptop, until they finish, need your approval or reach a limit.",
    href: "/cloud/",
    label: "Explore Cloud",
    order: "max-lg:-order-1",
  },
  {
    title: "Can I manage my agents from my phone?",
    copy: "Yes. Sign in to LegionCode Cloud in your phone’s browser to follow a task, approve a command or review a diff. You can continue the same conversation when you’re back at your desk.",
    href: "/cloud/#access",
    label: "Get Cloud access",
    order: "max-lg:-order-1",
  },
  {
    title: "What happens to my code and credentials?",
    copy: "Your model provider receives the context you send, which can include source code. Cloud checks out your repository in a sandbox and encrypts API keys at rest. Desktop stores local keys in an unencrypted database protected by macOS file permissions.",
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
        className="grid scroll-mt-16 gap-10 py-16 sm:py-20 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-24"
      >
        <div>
          <h2
            id="faq-title"
            className="text-4xl font-medium leading-[1.05] tracking-[-0.05em] text-white sm:text-5xl"
          >
            Frequently asked questions
          </h2>
          <a
            href="/pricing/"
            className="mt-5 inline-block text-sm hover:underline"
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
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-5 text-lg font-medium tracking-tight text-pretty group-first:pt-1 text-white [&::-webkit-details-marker]:hidden">
                {title}
                <Plus
                  size={18}
                  className="shrink-0 text-zinc-400 group-open:rotate-45"
                />
              </summary>
              <p className="-mt-2 max-w-2xl leading-relaxed text-zinc-400">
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
