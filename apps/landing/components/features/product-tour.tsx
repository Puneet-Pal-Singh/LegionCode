import { Plus } from "lucide-react";
import Worktrees from "./worktrees";
import Security from "./security";
import Harnesses from "./harnesses";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";

const questions = [
  [
    "What does LegionCode cost?",
    "LegionCode Desktop is free and open source under the MIT license. You pay your model provider for API usage. LegionCode Cloud compute is separate and currently requires an invitation.",
  ],
  [
    "Can I use my existing subscription?",
    "If your harness offers account sign-in, use it to connect your existing plan. For direct model access, use an API key. Some subscriptions bill API usage separately.",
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
    "Where can I run LegionCode?",
    "Install Desktop on an Apple silicon Mac, or use Cloud in a browser on Windows, Linux or macOS. Check the installation notes on GitHub before you download Desktop.",
  ],
];

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-[1376px] px-5 sm:px-8">
      <Harnesses />
      <CloudSection />
      <ByokSection />
      <Worktrees />
      <Security />
      <section className="grid gap-10 py-20 sm:py-24 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-28">
        <h2 className="text-4xl font-medium leading-[1.05] tracking-[-0.05em] text-white sm:text-5xl">
          Frequently asked questions
        </h2>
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
