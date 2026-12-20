import { ArrowUpRight } from "lucide-react";
import { FaApple } from "react-icons/fa6";
import { site } from "@/lib/site";

export function GetStarted() {
  return (
    <div className="mt-7 flex flex-wrap items-center justify-center gap-3 text-sm font-medium">
      <a
        href={site.desktopPreview}
        className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-black transition-colors hover:bg-zinc-200"
      >
        <FaApple aria-hidden size={17} /> Get the Mac preview
      </a>
      <a
        href="/cloud/"
        className="inline-flex h-11 items-center gap-2 rounded-full border border-white/20 bg-zinc-950 px-5 text-white transition-colors hover:border-white/60"
      >
        Request Cloud access <ArrowUpRight size={16} />
      </a>
    </div>
  );
}

export default function LandingHero() {
  return (
    <section className="px-5 pt-14 pb-10 text-center sm:pt-20 sm:pb-14">
      <h1 className="text-balance text-[clamp(2.6rem,5.45vw,5.6rem)] font-medium leading-[1.05] tracking-[-0.065em] text-white">
        Run coding agents in parallel
      </h1>
      <p className="mx-auto mt-5 max-w-[36rem] text-balance text-base leading-[1.55] tracking-[-0.015em] text-zinc-400 sm:text-lg">
        Build on your Mac and in the cloud. Bring your own models, preview the
        app, and review every diff in one open-source workspace.
      </p>
      <GetStarted />
    </section>
  );
}
