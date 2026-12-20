"use client";

import React, { useState } from "react";
import Link from "next/link";

import { Github, Menu, X, ArrowUpRight } from "lucide-react";
import { site } from "@/lib/site";
import LegionCodeMark from "@/components/logo/legioncode-mark";

const navigation = [
  ["Cloud", "/#cloud"],
  ["Integrations", "/#integrations"],
  ["Providers", "/#byok"],
  ["Security", "/#security"],
  ["Docs", "/docs/"],
  ["Changelog", "/docs/changelog/"],
];

export default function Header() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-black px-5">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-5">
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
          className={`${mobileMenuOpen ? "flex" : "hidden"} absolute inset-x-0 top-full flex-col gap-5 border-b border-white/15 bg-black p-6 text-sm text-zinc-300 lg:static lg:flex lg:flex-row lg:items-center lg:gap-8 lg:border-0 lg:p-0`}
        >
          {navigation.map(([name, href]) => (
            <a
              key={href}
              href={href}
              onClick={() => setMobileMenuOpen(false)}
              className="hover:text-white"
            >
              {name}
            </a>
          ))}
          <a
            href={site.githubUrl}
            className="flex items-center gap-2 hover:text-white"
          >
            <Github size={16} /> GitHub
          </a>
        </nav>
        <div className="flex items-center gap-3">
          <Link
            href="https://app.legioncode.dev/login"
            prefetch={false}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-2 text-xs font-medium text-black hover:bg-zinc-200 max-[365px]:hidden"
          >
            Sign in <ArrowUpRight size={14} />
          </Link>
          <button
            type="button"
            aria-label={mobileMenuOpen ? "Close navigation" : "Open navigation"}
            aria-controls="primary-nav"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="rounded-lg border border-white/15 p-2 lg:hidden"
          >
            {mobileMenuOpen ? <X size={16} /> : <Menu size={16} />}
          </button>
        </div>
      </div>
    </header>
  );
}
