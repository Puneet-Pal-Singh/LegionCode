"use client";

import { useCloudTour } from "@/hooks/use-cloud-tour";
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
    body: "Start two tasks from the same branch. Each agent can edit files and run tests in its own sandbox without interrupting the other.",
    guide: "parallel-tasks/#separate-the-work",
  },
  {
    title: "Approve a command",
    scene: 0,
    body: "When an agent needs permission, it pauses. Open the chat on your phone, check the command and approve the test run when you’re ready.",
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
  const {
    track,
    trackStyle,
    stage: frame,
    active: index,
    select,
  } = useCloudTour(stages.length);
  const stage = stages[index];
  return (
    <section
      aria-label="Interactive Cloud example"
      ref={track}
      style={trackStyle}
      className="cloud-tour mx-auto mb-16 max-w-2xl md:max-w-none lg:mb-24"
    >
      <div
        ref={frame}
        className="sticky grid items-center gap-7 md:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.4fr_1fr] lg:gap-14"
      >
        <CloudWindow active={stage.scene} />
        <div className="cloud-tabs grid lg:block">
          <h2 className="mb-5 text-sm font-medium text-zinc-400">
            Try the Cloud workflow
          </h2>
          <div className="mb-5 flex gap-1 rounded-xl bg-zinc-900 p-1 lg:hidden">
            {["Setup", "Tasks", "Approval", "Review"].map((label, i) => (
              <button
                key={label}
                aria-pressed={index === i}
                onClick={() => select(i)}
                className="min-h-11 flex-1 rounded-lg py-2.5 text-xs font-medium text-zinc-400 aria-pressed:bg-zinc-700 aria-pressed:text-white"
              >
                {label}
              </button>
            ))}
          </div>
          {stages.map(({ title, body, guide }, i) => (
            <div
              key={title}
              className={`cloud-option max-lg:col-start-1 max-lg:row-start-3 lg:border-t lg:border-white/15 lg:last:border-b ${index === i ? "" : "max-lg:invisible"}`}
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
                aria-hidden={index !== i}
                inert={index !== i}
                className="cloud-copy"
              >
                <div className="overflow-hidden">
                  <div className="pb-5 lg:pl-8">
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
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
