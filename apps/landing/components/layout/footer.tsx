import Link from "next/link";
import { ArrowUp, ArrowUpRight } from "lucide-react";
import { FaXTwitter } from "react-icons/fa6";
import LegionCodeMark from "@/components/logo/legioncode-mark";
import { site } from "@/lib/site";

const groups = {
  Product: [
    ["Mac install guide", "/download/"],
    ["Cloud", "/cloud/"],
    ["Pricing", "/pricing/"],
    ["Coding agents", "/#integrations"],
    ["Security", "/#security"],
  ],
  Resources: [
    ["Interactive demo", "/#workspace"],
    ["Documentation", "/docs/"],
    ["Git worktrees", "/#worktrees"],
    ["Models and BYOK", "/#byok"],
    ["Changelog", "/docs/changelog/"],
  ],
  "Open source": [
    ["GitHub", site.githubUrl],
    ["Releases", site.desktopReleases],
    ["Issues", site.githubUrl + "/issues"],
    ["MIT License", site.githubUrl + "/blob/dev/LICENSE"],
  ],
};

export default function Footer() {
  return (
    <footer id="footer" className="mx-auto w-full max-w-[1376px] px-5 sm:px-8">
      <div className="grid gap-10 border-t border-white/15 py-12 md:grid-cols-[1fr_2fr] md:py-16">
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 md:flex-col md:items-start md:justify-start md:gap-5">
          <Link
            href="/"
            className="flex items-center gap-2 text-xl font-semibold tracking-tight text-white"
          >
            <LegionCodeMark className="size-7" />
            LegionCode
          </Link>
          <a
            href={site.xUrl}
            aria-label="LegionCode on X (@legioncodedev)"
            className="inline-flex items-center gap-2 text-sm text-zinc-400 transition-colors hover:text-white"
          >
            <FaXTwitter aria-hidden size={15} />
            @legioncodedev
          </a>
        </div>
        <nav
          aria-label="Footer"
          className="grid grid-cols-2 gap-x-4 gap-y-9 text-sm sm:grid-cols-3 sm:gap-x-8"
        >
          {Object.entries(groups).map(([title, links]) => (
            <div
              key={title}
              className="max-sm:last:col-span-full max-sm:last:[&_ul]:grid-cols-2"
            >
              <h3 className="mb-4 font-medium text-white">{title}</h3>
              <ul className="grid gap-x-4 gap-y-1">
                {links.map(([name, href]) => (
                  <li
                    key={name}
                    className={
                      href === "/#workspace" ? "max-lg:hidden" : undefined
                    }
                  >
                    <a
                      className="group inline-flex items-center gap-1.5 py-1.5 text-zinc-400 transition-colors hover:text-white"
                      href={href}
                    >
                      {name}
                      {href.startsWith("https://") && (
                        <ArrowUpRight
                          aria-hidden
                          size={13}
                          className="text-zinc-600 group-hover:text-white"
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
      <div className="flex flex-wrap items-center gap-x-6 gap-y-4 border-t border-white/10 py-6 text-[13px] text-zinc-400">
        <span className="mr-auto">© 2026 LegionCode</span>
        <div className="order-last flex w-full gap-6 sm:order-none sm:w-auto">
          <a href="/privacy/" className="hover:text-white">
            Privacy
          </a>
          <a href="/terms/" className="hover:text-white">
            Terms
          </a>
        </div>
        <a
          href="#top"
          className="inline-flex items-center gap-1.5 py-1 hover:text-white sm:ml-6"
        >
          Back to top <ArrowUp aria-hidden size={14} />
        </a>
      </div>
    </footer>
  );
}
