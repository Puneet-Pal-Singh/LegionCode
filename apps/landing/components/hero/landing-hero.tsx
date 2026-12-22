import { ArrowUpRight } from "lucide-react";
import { FaApple } from "react-icons/fa6";
import { site } from "@/lib/site";

export function GetStarted({
  align = "center",
}: {
  align?: "left" | "center";
}) {
  return (
    <div
      className={`mt-7 flex flex-wrap items-center gap-2 text-[13px] font-medium sm:gap-3 sm:text-sm max-[365px]:[&_a]:w-full ${align === "center" ? "justify-center" : "justify-start"}`}
    >
      <a
        href={site.desktopReleases}
        className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-white px-3.5 sm:px-5 text-black transition-colors hover:bg-zinc-200"
      >
        <FaApple aria-hidden size={17} /> Download for macOS
      </a>
      <a
        href={site.agentsUrl}
        className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-white/20 bg-zinc-950 px-3.5 sm:px-5 text-white transition-colors hover:border-white/60"
      >
        Open Cloud <ArrowUpRight size={16} />
      </a>
    </div>
  );
}

export default function LandingHero() {
  return (
    <section className="px-5 pt-14 pb-10 text-center sm:pt-20 sm:pb-14">
      <h1 className="text-balance text-[clamp(2.6rem,5.45vw,5.6rem)] font-medium leading-[1.05] tracking-[-0.065em] text-white">
        Your codebase, in parallel
      </h1>
      <p className="mx-auto mt-5 max-w-[39rem] text-balance text-base leading-[1.55] tracking-[-0.015em] text-zinc-400 sm:text-lg">
        Have one agent build a dashboard while another fixes a connection bug.{" "}
        <span className="block">
          Run the app and review each diff in one open-source workspace.
        </span>
      </p>
      <GetStarted />
    </section>
  );
}
