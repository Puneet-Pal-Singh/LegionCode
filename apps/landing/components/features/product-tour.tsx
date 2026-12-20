import { Plus } from "lucide-react";
import Security from "./security";
import Harnesses from "./harnesses";
import { GetStarted } from "../hero/landing-hero";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";
import WorkflowSteps from "./workflow-steps";

const questions = [
  [
    "Is LegionCode free?",
    "LegionCode is MIT licensed. You can run it locally for free and pay your model provider directly for usage. Access to LegionCode Cloud is by invitation.",
  ],
  [
    "Can I use my existing agent subscription?",
    "We’re working on sign-in for Codex, Claude Code, Antigravity, and OpenCode. For now, connect a provider API key. A chat subscription may not include API usage.",
  ],
  [
    "What happens when I close my laptop?",
    "Cloud tasks keep running until they finish, need approval, or reach a limit. Open the same chat in your browser to pick up where you left off. Local tasks need your Mac to stay awake.",
  ],
  [
    "Can I reuse the same setup across Cloud tasks?",
    "We’re building reusable environments for up to eight repositories. You’ll be able to install dependencies once, verify the setup in a fresh sandbox, and start agents from that snapshot.",
  ],
  [
    "Does my code leave my computer?",
    "Local commands run on your Mac. The model provider receives the context needed for your request, which can include source code. Cloud tasks also check out your repository in a remote sandbox.",
  ],
  [
    "Does LegionCode run on Windows or Linux?",
    "You can use Cloud from a browser on Windows, Linux, or macOS. The downloadable Desktop preview is for Apple silicon Macs. It’s unsigned and supports first-time installations only.",
  ],
];

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-[1376px] px-5 sm:px-8">
      <Harnesses />
      <CloudSection />
      <ByokSection />
      <WorkflowSteps />
      <Security />
      <section className="grid gap-10 py-16 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-28">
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
      <section className="border-t border-white/10 py-20 text-center lg:py-28">
        <h2 className="text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
          Get started with LegionCode
        </h2>
        <GetStarted />
      </section>
    </div>
  );
}
