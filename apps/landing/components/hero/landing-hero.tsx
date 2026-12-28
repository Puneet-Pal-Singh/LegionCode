import { desktopInstaller, desktopRelease } from "@/lib/desktop-release";
import { ArrowUpRight } from "lucide-react";
import { FaApple } from "react-icons/fa6";

export function GetStarted({
  align = "center",
}: {
  align?: "left" | "center";
}) {
  return (
    <div className={align === "center" ? "text-center" : "text-left"}>
      <div
        className={`mt-7 flex flex-wrap items-center gap-2 text-[13px] font-medium sm:gap-3 sm:text-sm max-[365px]:[&_a]:w-full ${align === "center" ? "justify-center" : "justify-start"}`}
      >
        <a
          href={desktopInstaller}
          download={desktopRelease.file}
          aria-describedby={`installer-note-${align}`}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-white px-3.5 sm:px-5 text-black transition-colors hover:bg-zinc-200"
        >
          <FaApple aria-hidden size={17} /> Download for macOS
        </a>
        <a
          href="/cloud/"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-white/20 bg-zinc-950 px-3.5 sm:px-5 text-white transition-colors hover:border-white/60"
        >
          Explore Cloud <ArrowUpRight size={16} />
        </a>
      </div>
      <p
        id={`installer-note-${align}`}
        className="mt-3 text-balance text-xs leading-5 text-zinc-400"
      >
        Unsigned Apple silicon preview for first installs only.{" "}
        <a
          href="/download/"
          className="whitespace-nowrap underline decoration-zinc-600 underline-offset-4 hover:text-white"
        >
          Install guide
        </a>
      </p>
    </div>
  );
}

export default function LandingHero() {
  return (
    <section className="px-5 pt-14 pb-12 text-center sm:pt-20 sm:pb-16">
      <h1 className="text-balance text-[clamp(1.75rem,8.7vw,5.6rem)] font-medium leading-[1.05] tracking-[-0.06em] text-white sm:text-[clamp(3.5rem,5.45vw,5.6rem)]">
        Build anything with a{" "}
        <span className="block">legion of coding agents</span>
      </h1>
      <p className="mx-auto mt-5 max-w-[45rem] text-balance text-base leading-[1.55] tracking-[-0.015em] text-zinc-400 sm:text-lg">
        Run Claude Code, Codex and open‑weight models in parallel on your Mac or
        in the cloud. Bring your API keys and subscriptions to one open‑source
        workspace.
      </p>
      <GetStarted />
    </section>
  );
}
