"use client";

import React, { useState } from "react";
import Link from "next/link";

import { Github, Menu, X, ArrowUpRight } from "lucide-react";
import { site } from "@/lib/site";
import DesktopDownload from "@/components/desktop-download";
import LegionCodeMark from "@/components/logo/legioncode-mark";

const agents = ["Agents", "/#integrations"];
const cloud = ["Cloud", "/cloud/"];
const resources = [
  ["Models", "/#byok"],
  ["Security", "/#security"],
  ["Pricing", "/pricing/"],
  ["Docs", "/docs/"],
];

export default function Header() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const navigation = mobileMenuOpen
    ? [cloud, agents, ...resources]
    : [agents, cloud, ...resources];

  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-black px-4 min-[365px]:px-5">
      <div className="mx-auto flex h-16 max-w-[1680px] items-center justify-between gap-2 min-[365px]:gap-5">
        <Link
          href="/"
          className="flex items-center gap-2 text-xl font-semibold tracking-tight text-white"
          onClick={() => setMobileMenuOpen(false)}
        >
          <LegionCodeMark className="size-7" /> LegionCode
        </Link>
        <nav
          id="primary-nav"
          aria-label="Primary"
          className={`${mobileMenuOpen ? "flex" : "hidden"} absolute inset-x-0 top-full max-lg:max-h-[calc(100dvh-4rem)] max-lg:overflow-y-auto flex-col gap-1 border-b border-white/15 bg-black px-5 py-3 text-base lg:text-sm text-zinc-300 lg:static lg:flex lg:flex-row lg:items-center lg:gap-4 xl:gap-7 lg:border-0 lg:p-0`}
        >
          <DesktopDownload variant="navigation" />
          {navigation.map(([name, href]) => (
            <a
              key={href}
              href={href}
              onClick={() => setMobileMenuOpen(false)}
              className={`flex min-h-11 items-center hover:text-white lg:min-h-0 ${href === "/cloud/" ? "max-lg:font-medium max-lg:text-white" : ""}`}
            >
              {name}
            </a>
          ))}
          <a
            href="/download/"
            onClick={() => setMobileMenuOpen(false)}
            className="flex min-h-11 items-center hover:text-white lg:min-h-0 lg:desktop-cta:hidden"
          >
            Mac install guide
          </a>
          <a
            href={site.githubUrl}
            className="flex min-h-11 items-center gap-2 hover:text-white lg:min-h-0"
          >
            <Github size={16} /> GitHub
          </a>
        </nav>
        <div className="flex items-center gap-3">
          <a
            href={site.agentsUrl}
            className="inline-flex items-center gap-1 relative rounded-lg bg-white px-3 py-2 text-xs font-medium text-black hover:bg-zinc-200 max-lg:after:absolute max-lg:after:-inset-y-1.5"
          >
            Sign in <ArrowUpRight size={14} className="max-[365px]:hidden" />
          </a>
          <button
            type="button"
            aria-label={mobileMenuOpen ? "Close navigation" : "Open navigation"}
            aria-controls="primary-nav"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="relative rounded-lg border border-white/15 p-2 after:absolute after:-inset-1.5 lg:hidden"
          >
            {mobileMenuOpen ? <X size={16} /> : <Menu size={16} />}
          </button>
        </div>
      </div>
    </header>
  );
}
