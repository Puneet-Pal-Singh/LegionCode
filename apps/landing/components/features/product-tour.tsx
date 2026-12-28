import { Plus } from "lucide-react";
import Worktrees from "./worktrees";
import Security from "./security";
import Harnesses from "./harnesses";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";

const questions = [
  [
    "Can I use Desktop without paying for Cloud?",
    "Yes. Desktop is free and open source. You can run tasks on an Apple silicon Mac without an invitation. You still need a model provider or a supported agent account.",
  ],
  [
    "What do I pay for with my own API key?",
    "Your provider bills your account directly for tokens. LegionCode adds no markup. Cloud compute is separate and invite-only. We haven’t announced Cloud pricing yet.",
  ],
  [
    "Can I use my existing subscription?",
    "Connect your ChatGPT account through Codex or sign in through Claude Code where supported. Your plan limits still apply. Check Settings → Coding agents for connections available in your build.",
  ],
  [
    "Can I use open-weight models?",
    "Yes. Connect a supported provider such as OpenRouter and choose a model from your account’s catalog. Even when commands run on your Mac, the provider runs the model and receives the context you send.",
  ],
  [
    "Can two agents work on the same repository?",
    "Yes. On your Mac, choose a different Git worktree for each chat. In Cloud, each task gets a separate checkout, even when both start from the same branch. Review any overlapping edits before you merge.",
  ],
  [
    "What happens when I close my laptop?",
    "Cloud tasks keep running until they finish, need approval or reach a limit. Reopen the chat from any browser to pick up where you left off. Local tasks need your Mac to stay awake.",
  ],
  [
    "Does my code leave my computer?",
    "Local commands run on your Mac. Your model provider receives context for each request, which can include source code. Cloud tasks also check out your repository in a remote sandbox.",
  ],
  [
    "What do I need to run LegionCode on my Mac?",
    "You’ll need a Mac with Apple silicon and a first-time installation of LegionCode. Local tasks also require Node.js and npm. The Mac install guide covers setup and preview limitations.",
  ],
];

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-[1376px] px-5 sm:px-8">
      <div className="flex flex-col">
        <Harnesses />
        <CloudSection />
      </div>
      <ByokSection />
      <Worktrees />
      <Security />
      <section className="grid gap-10 py-20 sm:py-24 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-28">
        <div>
          <h2 className="text-4xl font-medium leading-[1.05] tracking-[-0.05em] text-white sm:text-5xl">
            Frequently asked questions
          </h2>
          <a
            href="/pricing/"
            className="mt-5 inline-block text-sm hover:underline"
          >
            Compare Desktop and Cloud →
          </a>
        </div>
        <div>
          {questions.map(([title, copy]) => (
            <details
              key={title}
              className="group border-b border-white/15 py-5 first:pt-1"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-lg font-medium tracking-tight text-white [&::-webkit-details-marker]:hidden">
                {title}
                <Plus
                  size={18}
                  className="shrink-0 text-zinc-400 group-open:rotate-45"
                />
              </summary>
              <p className="mt-3 max-w-2xl leading-relaxed text-zinc-400">
                {copy}
              </p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
