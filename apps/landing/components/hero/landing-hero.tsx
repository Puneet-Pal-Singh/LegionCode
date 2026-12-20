import { ArrowRight, Monitor } from "lucide-react";
import { site } from "@/lib/site";

export default function LandingHero() {
  return (
    <section className="relative isolate px-5 pt-16 pb-12 text-center sm:pt-16 sm:pb-12">
      <a
        href={site.githubUrl}
        className="mb-5 inline-block text-sm text-zinc-400 hover:text-white"
      >
        Open source · MIT license ↗
      </a>
      <h1 className="font-display text-[clamp(2.15rem,6.1vw,5.75rem)] leading-[1.02] font-medium tracking-[-0.065em] text-white">
        One workspace for
        <br />
        <span className="text-zinc-400">your coding agents.</span>
      </h1>
      <p className="mx-auto mt-6 max-w-[34rem] text-base leading-relaxed text-zinc-300 sm:text-lg text-balance">
        Run tasks side by side on your Mac or in isolated Cloud checkouts.
        Follow commands, steer agents and review each diff before you push.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3 text-sm font-medium">
        <a
          className="inline-flex items-center gap-2 rounded-lg bg-white px-5 py-3 text-black hover:bg-blue-100"
          href="/cloud/"
        >
          Request Cloud access <ArrowRight size={16} />
        </a>
        <a
          className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-black px-5 py-3 hover:border-white"
          href={site.desktopPreview}
        >
          <Monitor size={16} /> Mac preview
        </a>
      </div>
    </section>
  );
}
