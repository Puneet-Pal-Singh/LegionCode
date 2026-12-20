"use client";

import React from "react";
import { site } from "@/lib/site";

export default function Footer() {
  return (
    <footer className="bg-black pt-0 pb-12 relative mt-auto select-none overflow-hidden">

      <div className="max-w-7xl mx-auto px-6 relative">
        {/* Legal status footer bar */}
        <div className="pt-8 border-t border-white/[0.05] flex flex-col md:flex-row items-center justify-between text-zinc-500 text-[10px] font-mono gap-4">
          <div className="flex items-center gap-3">
            <span className="text-zinc-650">
              © 2026 LegionCode. MIT License.
            </span>
          </div>
          <div className="flex items-center gap-4">
            <a
              href="/terms/"
              className="py-1 hover:text-white transition-colors"
            >
              Terms
            </a>
            <a
              href="/privacy/"
              className="py-1 hover:text-white transition-colors"
            >
              Privacy
            </a>
            <a
              href={site.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors relative group py-1"
            >
              <span>GitHub</span>
              <span className="absolute bottom-0 left-0 w-full h-[1px] bg-white scale-x-0 group-hover:scale-x-100 transition-transform origin-left duration-200" />
            </a>
            <span className="text-zinc-800 select-none">·</span>
            <a
              href={site.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-white transition-colors relative group py-1"
            >
              <span>Docs</span>
              <span className="absolute bottom-0 left-0 w-full h-[1px] bg-white scale-x-0 group-hover:scale-x-100 transition-transform origin-left duration-200" />
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
