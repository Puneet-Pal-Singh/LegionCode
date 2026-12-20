import { ArrowRight, Monitor } from "lucide-react";
import { site } from "@/lib/site";

export default function LandingHero() {
  return (
    <section className="relative isolate px-5 pt-16 pb-12 text-center sm:pt-16 sm:pb-12">
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 560"
        preserveAspectRatio="none"
        className="absolute inset-x-0 top-0 -z-10 h-[130%] w-full opacity-50 md:opacity-100"
      >
        <defs>
          <linearGradient id="branches" x2="0" y2="1">
            <stop stopColor="#7796ff" stopOpacity="0" />
            <stop offset=".54" stopColor="#82acff" />
            <stop offset="1" stopColor="#c5afff" stopOpacity=".1" />
          </linearGradient>
        </defs>
        {[false, true].map((right) => (
          <g
            key={String(right)}
            transform={right ? "translate(1440 0) scale(-1 1)" : undefined}
          >
            {Array.from({ length: 36 }, (_, i) => (
              <path
                key={i}
                fill="none"
                stroke="url(#branches)"
                strokeWidth={i % 12 === 0 ? 2 : 1}
                opacity={i % 12 === 0 ? 0.85 : 0.35}
                d={`M -20 ${10 + i * 9} C ${250 - i * 6} ${80 + i * 10}, ${90 + i * 6} ${390 - i * 4}, ${410 + i * 6} 530`}
              />
            ))}
          </g>
        ))}
      </svg>
      <a
        href={site.githubUrl}
        className="mb-5 inline-block text-sm text-[#aec5ff] hover:underline"
      >
        Open source · MIT license ↗
      </a>
      <h1 className="font-display text-[clamp(2.15rem,6.1vw,5.75rem)] leading-[1.02] font-medium tracking-[-0.065em] text-white">
        One workspace for
        <br />
        <span className="text-[#aec5ff]">your coding agents.</span>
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
          className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-black/60 px-5 py-3 hover:border-white"
          href={site.desktopPreview}
        >
          <Monitor size={16} /> Mac preview
        </a>
      </div>
    </section>
  );
}
