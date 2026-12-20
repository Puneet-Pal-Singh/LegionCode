import {
  ArrowUpRight,
  Check,
  ChevronDown,
  GitPullRequest,
  Paperclip,
  Plus,
} from "lucide-react";

const steps = [
  {
    title: "Start with a task",
    copy: "Pick a branch, attach the files that matter, and tell the agent what to build.",
    slug: "quickstart",
    visual: (
      <div className="w-full rounded-2xl border border-white/15 bg-[#101011] p-4">
        <div className="mb-3 flex items-center gap-2 text-xs text-zinc-400">
          <Paperclip size={13} />
          export.ts
        </div>
        <p>Fix CSV exports for names that contain commas.</p>
        <div className="mt-4 flex items-center gap-2 text-xs text-zinc-300">
          <Plus size={15} /> GPT-5 <ChevronDown size={13} />
          <span className="ml-auto">Supervised</span>
        </div>
      </div>
    ),
  },
  {
    title: "Steer while it runs",
    copy: "Change direction mid-task or queue a follow-up. See exactly which files the agent edits and which commands it runs.",
    slug: "runs",
    visual: (
      <div className="w-full space-y-3">
        <p className="flex items-center gap-2 text-zinc-400">
          <Check size={14} /> Edited{" "}
          <span className="text-white">export.ts</span>
        </p>
        <p className="flex items-center gap-2 text-zinc-400">
          <Check size={14} /> Ran{" "}
          <code className="text-xs text-white">pnpm lint</code>
        </p>
        <div className="rounded-xl border border-white/10 bg-[#101011] px-3 py-2.5">
          <p>Handle double quotes, too.</p>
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
    title: "Review the diff",
    copy: "Leave comments on individual lines, ask for revisions, and open a pull request when you’re ready.",
    slug: "review",
    visual: (
      <div className="w-full overflow-hidden rounded-xl border border-white/15 bg-[#101011]">
        <div className="flex gap-2 p-3 text-xs">
          <ChevronDown size={14} />
          export.ts <span className="ml-auto text-emerald-400">+1</span>
          <span className="text-red-400">−1</span>
        </div>
        <p className="bg-red-400/10 px-3 py-1 font-mono text-xs text-rose-300">
          − row.join(&quot;,&quot;)
        </p>
        <p className="bg-emerald-400/10 px-3 py-1 font-mono text-xs text-emerald-300">
          + row.map(quote).join(&quot;,&quot;)
        </p>
        <div className="flex items-center gap-2 p-3 text-xs">
          <GitPullRequest size={14} />
          Create pull request
        </div>
      </div>
    ),
  },
];

export default function WorkflowSteps() {
  return (
    <section id="workflow" className="border-t border-white/10 py-16 lg:py-28">
      <h2 className="text-4xl font-medium tracking-[-0.05em] text-white sm:text-5xl">
        From prompt to pull request
      </h2>
      <div className="mt-10 grid gap-10 lg:grid-cols-3 lg:gap-5">
        {steps.map(({ title, copy, slug, visual }) => (
          <a key={slug} href={`/docs/${slug}/`} className="group">
            <div
              aria-hidden
              className="flex h-56 items-center justify-center rounded-2xl border border-white/10 bg-zinc-950 p-6 text-sm text-zinc-200 transition-colors group-hover:border-white/30 sm:p-9 lg:p-6 xl:p-9"
            >
              {visual}
            </div>
            <h3 className="mt-6 flex items-center gap-2 text-xl font-medium tracking-tight text-white">
              {title}
              <ArrowUpRight
                className="text-zinc-500 group-hover:text-white"
                size={16}
              />
            </h3>
            <p className="mt-2 max-w-md leading-relaxed text-zinc-400">
              {copy}
            </p>
          </a>
        ))}
      </div>
    </section>
  );
}
