import { site } from "@/lib/site";
import LegionCodeMark from "@/components/logo/legioncode-mark";

const links = [
  ["GitHub", site.githubUrl],
  ["Docs", "/docs/"],
  ["Changelog", "/docs/changelog/"],
  ["Privacy", "/privacy/"],
  ["Terms", "/terms/"],
];

export default function Footer() {
  return (
    <footer className="mx-auto w-full max-w-[1248px] px-5 pb-10 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-6 border-t border-white/10 pt-8 text-sm text-zinc-400">
        <a href="/" className="inline-flex items-center gap-2 hover:text-white">
          <LegionCodeMark className="size-5" />© 2026 LegionCode
        </a>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-3">
          {links.map(([name, href]) => (
            <a key={name} className="hover:text-white" href={href}>
              {name}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
