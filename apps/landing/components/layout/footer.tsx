import Link from "next/link";
import { ArrowUp, ArrowUpRight } from "lucide-react";
import { GetStarted } from "@/components/hero/landing-hero";
import LegionCodeMark from "@/components/logo/legioncode-mark";
import { site } from "@/lib/site";
import FooterWordmark from "./footer-wordmark";

const groups = {
  Product: [
    ["Desktop", "/#workspace"],
    ["Cloud", "/cloud/"],
    ["Git worktrees", "/#worktrees"],
    ["Coding harnesses", "/#integrations"],
    ["Security", "/#security"],
  ],
  Resources: [
    ["Documentation", "/docs/"],
    ["Model providers", "/docs/providers/"],
    ["Changelog", "/docs/changelog/"],
    ["GitHub", site.githubUrl],
    ["Releases", site.desktopReleases],
  ],
};

export default function Footer() {
  return (
    <footer id="footer" className="mx-auto w-full max-w-[1376px] px-5 sm:px-8">
      <div className="grid gap-14 border-t border-white/15 pt-14 pb-12 sm:pt-20 lg:grid-cols-2 lg:gap-5 lg:pb-16">
        <div>
          <h2 className="text-4xl font-medium tracking-[-0.055em] text-white sm:text-5xl">
            Get LegionCode
          </h2>
          <GetStarted align="left" />
        </div>
        <nav
          aria-label="Footer"
          className="grid grid-cols-2 gap-5 text-sm sm:text-[15px]"
        >
          {Object.entries(groups).map(([title, links]) => (
            <div key={title}>
              <h3 className="mb-4 text-zinc-400">{title}</h3>
              <ul className="space-y-3">
                {links.map(([name, href]) => (
                  <li key={name}>
                    <a
                      className="group inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                      href={href}
                    >
                      {name}
                      {href.startsWith("https://") && (
                        <ArrowUpRight
                          aria-hidden
                          size={14}
                          className="text-zinc-500 group-hover:text-white"
                        />
                      )}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <FooterWordmark />
      <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-5 border-t border-white/15 py-7 text-[13px] text-zinc-400 sm:mt-12 sm:text-sm">
        <Link
          href="/"
          className="mr-auto inline-flex items-center gap-2 hover:text-white"
        >
          <LegionCodeMark className="size-6 text-zinc-200" />© 2026 LegionCode
        </Link>
        <div className="order-last flex w-full items-center gap-5 sm:order-none sm:w-auto sm:gap-7">
          <a href="/privacy/" className="hover:text-white">
            Privacy
          </a>
          <a href="/terms/" className="hover:text-white">
            Terms
          </a>
          <a
            href={site.githubUrl + "/blob/dev/LICENSE"}
            className="hover:text-white"
          >
            MIT License
          </a>
        </div>
        <a
          href="#top"
          aria-label="Back to top"
          className="grid size-9 place-items-center rounded-full border border-white/20 hover:border-white/60 hover:text-white"
        >
          <ArrowUp size={16} />
        </a>
      </div>
    </footer>
  );
}
