import { ModelLabel } from "../playground/model-picker";
import {
  ArrowUpRight,
  Check,
  FileDiff,
  MessageSquareText,
  Terminal,
  ChevronDown,
  GitPullRequest,
  Paperclip,
  ShieldCheck,
} from "lucide-react";
import "./workflow-steps.css";

const steps = [
  {
    Icon: MessageSquareText,
    title: "Give the agent context",
    copy: "Choose a branch and attach files, screenshots or a stack trace.",
    slug: "parallel-tasks",
    visual: (
      <div className="w-full rounded-2xl border border-white/15 bg-[#101011] p-4">
        <div className="mb-3 flex items-center gap-2 text-xs text-zinc-400">
          <Paperclip size={13} />
          payments.ts
        </div>
        <p>
          A retry after a timeout charged this order twice. Trace both
          deliveries and fix the worker.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-zinc-300">
          <ShieldCheck size={15} /> Approve for me
          <span className="ml-auto flex items-center gap-1">
            <ModelLabel />
          </span>
        </div>
      </div>
    ),
  },
  {
    Icon: Terminal,
    title: "Steer while it runs",
    copy: "See every edit and command. Redirect the agent or queue a follow-up.",
    slug: "runs",
    visual: (
      <div className="w-full space-y-3 rounded-2xl border border-white/15 bg-[#0c0d10] p-4">
        <p className="flex items-center gap-2 text-zinc-400">
          <Check size={14} className="text-emerald-400" /> Edited{" "}
          <span className="text-white">payments.ts</span>
        </p>
        <p className="flex items-center gap-2 text-zinc-400">
          <Check size={14} className="text-emerald-400" /> Ran{" "}
          <code className="text-xs text-white">pnpm replay:payment</code>
        </p>
        <div className="rounded-xl border border-white/10 bg-[#101011] px-3 py-2.5">
          <p>Replay the retry on a second worker after a restart.</p>
          <div className="mt-2 flex justify-end gap-2 text-xs">
            <span className="px-2 py-1 text-zinc-400">Queue</span>
            <span className="rounded-md bg-white px-2 py-1 text-black">
              Steer
            </span>
          </div>
        </div>
      </div>
    ),
  },
  {
    Icon: FileDiff,
    title: "Review the diff",
    copy: "Comment on individual lines, request changes and open a pull request.",
    slug: "review",
    visual: (
      <div className="w-full overflow-hidden rounded-xl border border-white/15 bg-[#101011]">
        <div className="flex gap-2 p-3 text-xs">
          <ChevronDown size={14} />
          payments.ts <span className="ml-auto text-emerald-400">+1</span>
          <span className="text-red-400">−1</span>
        </div>
        <p className="bg-red-400/10 px-3 py-1 break-words font-mono text-xs text-rose-300">
          − await charge(amount)
        </p>
        <p className="patch-line bg-emerald-400/10 px-3 py-1 break-words font-mono text-xs text-emerald-300">
          + await charge(amount, &#123; idempotencyKey &#125;)
        </p>
        <div className="pull-request flex items-center gap-2 p-3 text-xs text-zinc-200">
          <GitPullRequest size={14} />
          Create pull request
        </div>
      </div>
    ),
  },
];

export default function WorkflowSteps() {
  return (
    <section id="workflow">
      <div className="workflow-notes">
        <h2 className="text-balance text-4xl font-medium leading-[1.06] tracking-[-0.05em] text-white sm:text-5xl">
          From prompt to pull request
        </h2>
        {steps.map(({ title, copy, slug, Icon }, index) => (
          <a
            key={slug}
            href={`/docs/${slug}/`}
            style={{ order: index * 2 + 1 }}
            className="group flex items-start gap-4"
          >
            <span className="step-icon">
              <Icon aria-hidden size={18} />
            </span>
            <div>
              <h3 className="flex items-center gap-2 text-xl font-medium tracking-tight text-white">
                {title}
                <ArrowUpRight
                  className="text-zinc-500 group-hover:text-white"
                  size={16}
                />
              </h3>
              <p className="mt-2 max-w-[36ch] text-pretty leading-relaxed text-zinc-400">
                {copy}
              </p>
            </div>
          </a>
        ))}
      </div>
      <div className="workflow-stream" aria-hidden="true">
        {steps.map(({ slug, visual }, index) => (
          <div key={slug} style={{ order: index * 2 + 2 }}>
            {visual}
          </div>
        ))}
      </div>
    </section>
  );
}
