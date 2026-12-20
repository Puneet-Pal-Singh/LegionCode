import {
  ArrowUpRight,
  Box,
  FileKey,
  GitBranch,
  ShieldCheck,
  Plus,
} from "lucide-react";
import { providerPaths } from "@legioncode/client-ui/provider-paths";
import { SiClaudecode, SiOpencode } from "react-icons/si";
import { GetStarted } from "../hero/landing-hero";
import { site } from "@/lib/site";
import CloudSection from "./cloud-section";
import ByokSection from "./byok-section";
import WorkflowSteps from "./workflow-steps";

const security = [
  {
    Icon: Box,
    title: "Sandbox isolation",
    copy: "Each Cloud task runs in a separate sandbox with its own copy of your repository.",
    slug: "execution",
  },
  {
    Icon: GitBranch,
    title: "Repository access",
    copy: "Grant the GitHub app access to selected repositories. Revoke access from GitHub at any time.",
    slug: "repositories",
  },
  {
    Icon: ShieldCheck,
    title: "Command and edit approvals",
    copy: "Use Supervised mode to review proposed commands and file changes before the agent proceeds.",
    slug: "permissions",
  },
  {
    Icon: FileKey,
    title: "Credential storage",
    copy: "Cloud encrypts provider keys at rest. Desktop stores local keys in a database protected by OS file permissions.",
    slug: "credentials",
  },
];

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

function Integrations() {
  return (
    <section
      id="integrations"
      className="scroll-mt-12 py-16 text-center lg:py-24"
    >
      <h2 className="text-lg font-normal tracking-tight text-zinc-400">
        Coding agents coming to LegionCode
      </h2>
      <ul className="mx-auto mt-8 grid max-w-5xl grid-cols-2 items-center gap-x-3 gap-y-7 md:grid-cols-4">
        {[
          ["codex", "Codex"],
          ["claude", "Claude Code"],
          ["antigravity", "Antigravity"],
          ["opencode", "OpenCode"],
        ].map(([id, name]) => (
          <li
            key={id}
            className="flex items-center justify-center gap-2 text-sm font-semibold tracking-tight text-white sm:text-xl lg:text-2xl"
          >
            {id === "claude" ? (
              <SiClaudecode
                className="size-6 text-[#da825f] sm:size-8"
                aria-hidden
              />
            ) : id === "opencode" ? (
              <SiOpencode className="size-6 sm:size-8" aria-hidden />
            ) : (
              <svg
                aria-hidden
                className="size-6 sm:size-8"
                viewBox="0 0 24 24"
                fill="currentColor"
                fillRule="evenodd"
              >
                {providerPaths.get(id)?.map((d) => (
                  <path key={d} d={d} />
                ))}
              </svg>
            )}
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function ProductTour() {
  return (
    <div className="mx-auto max-w-[1248px] px-5 sm:px-8">
      <Integrations />
      <CloudSection />
      <ByokSection />
      <WorkflowSteps />
      <section
        id="security"
        className="grid scroll-mt-16 gap-10 border-y border-white/10 py-16 lg:grid-cols-[1fr_2fr] lg:gap-14 lg:py-28"
      >
        <div>
          <h2 className="text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
            Security
          </h2>
          <p className="mt-5 max-w-sm leading-relaxed text-zinc-400">
            Inspect how LegionCode handles your code, credentials, and agent
            permissions. The source is public under the MIT license.
          </p>
          <a
            href={site.githubUrl}
            className="mt-5 inline-flex items-center gap-1 text-sm text-white hover:underline"
          >
            View source on GitHub <ArrowUpRight size={15} />
          </a>
        </div>
        <div className="grid gap-9 sm:grid-cols-2">
          {security.map(({ Icon, title, copy, slug }) => (
            <a key={slug} className="group" href={`/docs/${slug}/`}>
              <Icon size={22} strokeWidth={1.5} className="text-zinc-300" />
              <h3 className="mt-4 flex items-center gap-1 text-base font-medium text-white">
                {title}
                <ArrowUpRight
                  size={14}
                  className="text-zinc-500 group-hover:text-white"
                />
              </h3>
              <p className="mt-2 text-[15px] leading-relaxed text-zinc-400">
                {copy}
              </p>
            </a>
          ))}
        </div>
      </section>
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
