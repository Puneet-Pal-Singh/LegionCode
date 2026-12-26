"use client";

import { useState } from "react";
import { CloudWindow } from "@/components/features/cloud-window";

const stages = [
  {
    title: "Prepare your environment",
    scene: 2,
    body: "Connect the repositories your agent needs and define the install script. In supported Desktop builds, you can verify the setup in a fresh sandbox and reuse it for future tasks.",
    guide: "parallel-tasks/#prepare-a-handoff",
  },
  {
    title: "Start parallel tasks",
    scene: 1,
    body: "Give one agent the live timeline and another the audit filters. Both start on main, each with its own copy of the code and its own build process.",
    guide: "parallel-tasks/#separate-the-work",
  },
  {
    title: "Approve a command",
    scene: 0,
    body: "A Cloud run pauses when it needs permission. Open the chat from another device, check the command and approve the test run when you’re ready.",
    guide: "permissions/",
  },
  {
    title: "Review the patch",
    scene: 3,
    body: "Inspect the changes before you merge. Save a private draft in LegionCode while you review the other task, then check how the two patches work together.",
    guide: "review/",
  },
];

export default function CloudWorkflow() {
  const [index, select] = useState(0);
  const stage = stages[index];
  return (
    <section
      aria-label="Interactive Cloud example"
      className="mx-auto mb-16 grid max-w-2xl items-center gap-7 lg:mb-24 lg:max-w-none lg:grid-cols-[1.4fr_1fr] lg:gap-14"
    >
      <CloudWindow active={stage.scene} />
      <div>
        <h2 className="mb-5 text-sm font-medium text-zinc-400">
          Try the Cloud workflow
        </h2>
        <div className="mb-5 flex gap-1 rounded-xl bg-zinc-900 p-1 lg:hidden">
          {["Setup", "Tasks", "Approval", "Review"].map((label, i) => (
            <button
              key={label}
              aria-pressed={index === i}
              onClick={() => select(i)}
              className="flex-1 rounded-lg py-2.5 text-xs font-medium text-zinc-400 aria-pressed:bg-zinc-700 aria-pressed:text-white"
            >
              {label}
            </button>
          ))}
        </div>
        {stages.map(({ title, body, guide }, i) => (
          <div
            key={title}
            className={`lg:border-t lg:border-white/15 lg:last:border-b ${index === i ? "" : "hidden lg:block"}`}
          >
            <button
              aria-expanded={index === i}
              aria-controls={`stage-${i}`}
              onClick={() => select(i)}
              className="hidden w-full cursor-pointer lg:flex items-center gap-4 py-4 text-left text-lg font-medium tracking-tight text-zinc-400 hover:text-zinc-200 aria-expanded:text-white sm:text-xl"
            >
              <span
                className={`font-mono text-xs ${index === i ? "text-blue-300" : "text-zinc-500"}`}
              >
                0{i + 1}
              </span>
              {title}
            </button>
            <div
              id={`stage-${i}`}
              hidden={index !== i}
              className="pb-5 lg:pl-8"
            >
              <h3 className="mb-2 text-xl font-medium tracking-tight lg:hidden">
                {title}
              </h3>
              <p className="text-[15px] leading-relaxed text-zinc-400">
                {body}
              </p>
              <a
                href={`/docs/${guide}`}
                className="mt-4 inline-block text-sm text-blue-200 hover:underline"
              >
                Read the guide →
              </a>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
