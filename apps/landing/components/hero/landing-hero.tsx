import { desktopInstaller, desktopRelease } from "@/lib/desktop-release";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { FaApple } from "react-icons/fa6";

export function GetStarted({
  align = "center",
}: {
  align?: "left" | "center";
}) {
  return (
    <div
      className={`mt-7 flex flex-wrap items-center justify-center gap-3 text-sm font-medium ${align === "left" ? "md:justify-start" : ""}`}
    >
      <a
        href={desktopInstaller}
        download={desktopRelease.file}
        title="Apple silicon only · Unsigned preview for first installs"
        className="hidden h-11 items-center justify-center gap-2 rounded-full bg-white px-5 text-black transition-colors hover:bg-zinc-200 lg:inline-flex"
      >
        <FaApple aria-hidden size={17} /> Download for macOS
      </a>
      <a
        href="/cloud/"
        className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-transparent bg-white px-6 text-[15px] text-black transition-colors hover:bg-zinc-200 lg:h-11 lg:border-white/20 lg:bg-zinc-950 lg:px-5 lg:text-sm lg:text-white lg:hover:border-white/60 lg:hover:bg-zinc-950"
      >
        Explore Cloud
        <ArrowRight size={17} aria-hidden className="lg:hidden" />
        <ArrowUpRight size={16} aria-hidden className="hidden lg:block" />
      </a>
    </div>
  );
}

export default function LandingHero() {
  return (
    <section className="px-5 pt-12 pb-6 text-center sm:pt-20 sm:pb-12 lg:pb-16">
      <h1 className="text-balance text-[clamp(1.5rem,8vw,5.6rem)] font-medium leading-[1.05] tracking-[-0.06em] text-white sm:text-[clamp(3.25rem,5.45vw,5.6rem)]">
        Build anything with{" "}
        <span className="block">a legion of coding agents</span>
      </h1>
      <p className="mx-auto mt-5 max-w-[47rem] text-balance text-base leading-[1.55] tracking-[-0.015em] text-zinc-400 sm:text-lg">
        <span className="mx-auto block max-w-md md:hidden">
          Run Claude Code and Codex in the cloud. Approve commands and review
          changes from your phone.
        </span>
        <span className="hidden md:inline">
          Run Claude Code, Codex and open‑weight models on your Mac or in the
          cloud.{" "}
          <span className="lg:block">
            Use your subscriptions and API keys in one open‑source workspace.
          </span>
        </span>
      </p>
      <GetStarted />
    </section>
  );
}
