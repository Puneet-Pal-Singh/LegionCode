import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import CloudBackground from "@/components/cloud/cloud-background";
import LogoAscii from "@/components/logo/logo-ascii";
import WaitlistForm from "@/components/cloud/waitlist-form";

export default function CloudPage() {
  return (
    <div className="min-h-screen bg-black font-sans text-zinc-100 flex flex-col selection:bg-white selection:text-black antialiased overflow-hidden relative">
      {/* BACKGROUND ASCII DEBRIS & TEXTURE WALL */}
      <CloudBackground />

      {/* HEADER SECTION - Minimal monochrome layout */}
      <Header />

      {/* CLOUD CENTRAL HERO (Perfect visual reproduction of the screenshot) */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 py-12 sm:px-6 sm:py-20 relative z-10">
        <div className="max-w-4xl w-full mx-auto flex flex-col items-center text-center">
          {/* EARLY ACCESS badge (in a subtle grey box) */}
          <div className="px-3 py-1 rounded border border-white/15 bg-zinc-900/60 text-zinc-400 font-mono text-[10px] tracking-[0.2em] uppercase mb-8 select-none">
            Private alpha
          </div>

          {/* Large Brand Lockup using custom high-fidelity responsive layout */}
          <LogoAscii badge="Cloud" />

          <h1 className="mt-4 max-w-lg text-3xl font-display tracking-tight">
            Give each task a clean checkout.
          </h1>
          <p className="mt-4 mb-8 max-w-md text-zinc-300">
            Connect a GitHub repository, choose a branch and bring a model
            provider key. Run tasks side by side and review each diff in your
            browser.
          </p>

          {/* Private-alpha registration */}
          <div className="w-full max-w-md px-2 sm:px-0">
            <WaitlistForm />

            <p className="text-[11px] leading-relaxed font-mono text-zinc-500 mt-4 select-none px-4 sm:px-0">
              Use the email associated with your GitHub account. We will send
              access instructions after approval.
            </p>

            <div className="mt-6 pt-4 border-t border-white/[0.05]">
              <Link
                href="/agents/"
                prefetch={false}
                className="inline-flex items-center gap-1.5 text-xs font-mono text-zinc-400 hover:text-white transition-all group"
              >
                <span>Already approved? Sign in to Cloud Agents</span>
                <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
          </div>
        </div>
      </main>

      {/* MIT LOWER BAR FOOTER */}
      <Footer />
    </div>
  );
}
