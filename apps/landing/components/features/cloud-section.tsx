"use client";

import { useCloudTour } from "@/hooks/use-cloud-tour";
import { ArrowRight, Box, ChevronRight, Laptop, Settings2 } from "lucide-react";
import { CloudWindow } from "./cloud-window";

const views = [
  {
    title: "Work beyond your desktop",
    copy: "Your agents keep working when you close your laptop. Follow progress, approve commands and review changes from anywhere.",
    Icon: Laptop,
  },
  {
    title: "Isolated sandboxes",
    copy: "Every task runs in its own sandbox with a separate copy of your repository. Agents can build, test and run code independently.",
    Icon: Box,
  },
  {
    title: "Reusable cloud environments",
    copy: "Configure your repositories, dependencies and environment variables once. Start new tasks with everything your agents need already in place.",
    Icon: Settings2,
  },
];

export default function CloudSection() {
  const { track, trackStyle, stage, active, select } = useCloudTour(
    views.length,
  );
  return (
    <section
      id="cloud"
      aria-labelledby="cloud-title"
      className="scroll-mt-16 border-t border-white/10 py-14 lg:py-20"
    >
      <div ref={track} className="cloud-tour" style={trackStyle}>
        <div ref={stage} className="cloud-stage sticky">
          <div className="cloud-heading mb-9 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-3">
            <h2
              id="cloud-title"
              className="text-3xl font-medium tracking-[-0.05em] text-white sm:text-5xl"
            >
              LegionCode Cloud
            </h2>
            <a
              href="/cloud/"
              className="hidden shrink-0 items-center gap-2 rounded-full lg:inline-flex bg-white px-5 py-3 text-sm font-medium text-black hover:bg-zinc-200"
            >
              Explore Cloud <ArrowRight size={15} />
            </a>
            <p className="col-span-full w-full max-w-[68ch] text-pretty text-lg leading-relaxed text-zinc-400">
              <span className="lg:hidden">
                Give each task its own sandbox. Your agents keep working when
                you close your laptop.
              </span>
              <span className="hidden lg:inline">
                Give your coding agents their own cloud environments. Run tasks
                in parallel and pick up where you left off from any browser.
              </span>
            </p>
          </div>
          <div className="cloud-showcase grid items-center gap-6 md:grid-cols-[1.2fr_1fr] lg:grid-cols-[1.36fr_1fr] lg:gap-12 xl:gap-16">
            <CloudWindow active={active} />
            <div
              role="group"
              aria-label="Explore LegionCode Cloud"
              className="cloud-options"
            >
              {views.map(({ title, copy, Icon }, index) => {
                const open = active === index;
                return (
                  <div
                    key={title}
                    className="cloud-option border-t border-white/15 last:border-b"
                  >
                    <button
                      className="group flex w-full cursor-pointer items-center gap-3 py-6 text-left text-xl font-medium tracking-tight text-zinc-400 hover:text-zinc-200 aria-expanded:text-white"
                      aria-expanded={open}
                      aria-disabled={open}
                      aria-controls={`cloud-detail-${index}`}
                      onClick={() => select(index)}
                    >
                      <Icon
                        size={19}
                        strokeWidth={1.6}
                        className="shrink-0 text-zinc-500 group-aria-expanded:text-blue-300"
                      />
                      {title}
                      <ChevronRight
                        className="ml-auto shrink-0 text-zinc-500 group-aria-expanded:rotate-90 group-aria-expanded:text-white motion-safe:transition-transform"
                        size={17}
                      />
                    </button>
                    <div
                      className="cloud-copy"
                      id={`cloud-detail-${index}`}
                      aria-hidden={!open}
                    >
                      <div className="overflow-hidden">
                        <p className="max-w-[48ch] pr-2 pb-6 pl-8 text-pretty leading-relaxed text-zinc-400">
                          {copy}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <a
        href="/cloud/#access"
        className="mx-auto mt-6 flex min-h-11 max-w-2xl items-center gap-2 text-sm font-medium text-white hover:underline lg:hidden"
      >
        Request Cloud access <ArrowRight aria-hidden size={16} />
      </a>
    </section>
  );
}
