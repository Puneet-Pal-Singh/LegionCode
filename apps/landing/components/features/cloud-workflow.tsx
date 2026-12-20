"use client";

import { useState } from "react";
import { ArrowRight, GitFork, Layers, FileDiff } from "lucide-react";

const steps = [
  {
    Icon: Layers,
    title: "Prepare a reusable environment",
    copy: "Pick up to eight repositories. Define the install script and allowed hosts, then verify the snapshot in a fresh sandbox before publishing it privately.",
    label: "Environment · checkout",
    rows: [
      ["Primary", "shop/web"],
      ["Dependency", "shop/payments"],
      ["Install", "pnpm install --frozen-lockfile"],
      ["Snapshot", "Verified"],
    ],
  },
  {
    Icon: GitFork,
    title: "Hand work to two Cloud agents",
    copy: "Send “use more cloud agents” in a local chat. Edit both assignments and confirm the branch and model. Your uncommitted files stay on your Mac.",
    label: "Cloud assignments · checkout",
    rows: [
      ["Implementation", "Reuse the payment key on retry"],
      ["Review only", "Trace duplicate charges after timeouts"],
      ["Starting branch", "main"],
      ["Checkouts", "2 isolated workspaces"],
    ],
  },
  {
    Icon: FileDiff,
    title: "Review before opening a PR",
    copy: "Compare each repository with its starting checkout. Save the diff and your notes as a private draft inside LegionCode. Nothing is posted to GitHub.",
    label: "Private draft · shop/web",
    rows: [
      ["Title", "Prevent duplicate payments on retry"],
      ["Changed file", "src/checkout/submit.ts"],
      ["Check", "Retry after an interrupted response"],
      ["Visibility", "Private"],
    ],
  },
];

export default function CloudWorkflow() {
  const [active, setActive] = useState(0);
  const step = steps[active];
  return (
    <section id="cloud" className="scroll-mt-16 border-t border-white/15 py-20">
      <p className="text-sm text-[#aec5ff]">LegionCode Cloud · Private alpha</p>
      <h2 className="mt-4 max-w-3xl font-display text-4xl tracking-tight text-white sm:text-5xl">
        Run parallel tasks without switching branches.
      </h2>
      <p className="mt-5 max-w-2xl leading-7">
        Connect a GitHub repository and give each agent a separate checkout.
        Follow both chats in your browser while your local files stay untouched.
      </p>
      <h3 className="mt-12 text-2xl text-white">
        In development · Multi-repo environments and handoffs
      </h3>
      <p className="mt-4 max-w-2xl leading-7">
        A payment times out. The customer retries and gets charged twice. Here’s
        how to split the investigation across the storefront and payment
        service.
      </p>
      <div className="mt-10 grid items-center gap-8 lg:grid-cols-[4fr_5fr] lg:gap-16">
        <div>
          {steps.map(({ Icon, title, copy }, index) => (
            <button
              key={title}
              type="button"
              aria-pressed={index === active}
              aria-controls="cloud-example"
              onClick={() => setActive(index)}
              className="block w-full border-l-2 border-white/15 py-4 pl-5 text-left text-zinc-400 hover:text-white aria-pressed:border-[#aec5ff] aria-pressed:text-white"
            >
              <span className="flex items-center gap-3 text-lg font-medium">
                <Icon size={19} className="shrink-0" />
                {title}
              </span>
              {active === index && (
                <span className="mt-3 block text-base leading-7 text-zinc-300">
                  {copy}
                </span>
              )}
            </button>
          ))}
        </div>
        <figure
          id="cloud-example"
          aria-live="polite"
          className="rounded-2xl border border-white/15 bg-zinc-950 p-6 sm:p-10"
        >
          <figcaption className="mb-6 flex items-center gap-3 font-mono text-sm text-[#aec5ff]">
            <step.Icon size={20} />
            {step.label}
          </figcaption>
          <dl>
            {step.rows.map(([name, value]) => (
              <div key={name} className="border-t border-white/10 py-3">
                <dt className="text-sm text-zinc-400">{name}</dt>
                <dd className="mt-1 break-words text-white">{value}</dd>
              </div>
            ))}
          </dl>
        </figure>
      </div>
      <a
        href="/docs/parallel-tasks/"
        className="mt-8 inline-flex items-center gap-2 text-[#aec5ff] hover:underline"
      >
        Read the workflow <ArrowRight size={16} />
      </a>
    </section>
  );
}
