import { ArrowRight, ArrowUpRight } from "lucide-react";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import WaitlistForm from "@/components/cloud/waitlist-form";
import { site } from "@/lib/site";
import CloudWorkflow from "./cloud-workflow";

export default function CloudPage() {
  return (
    <>
      <Header />
      <main className="mx-auto max-w-[1320px] px-5 sm:px-8">
        <section className="mx-auto max-w-5xl pt-14 pb-12 text-center sm:pt-20 sm:pb-16">
          <p className="mb-5 text-sm font-medium text-blue-300">
            LegionCode Cloud
          </p>
          <h1 className="text-[clamp(1.625rem,8.25vw,5rem)] leading-[1.05] font-medium tracking-[-0.06em] text-balance">
            Close your laptop. <br />
            Your agents keep going.
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base sm:text-lg leading-relaxed text-balance text-zinc-400">
            Run tasks in parallel, each in its own sandbox. Open the same chat
            in your browser to approve a command or review a diff.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-2 sm:gap-3 max-[420px]:[&_a]:grow text-sm font-medium">
            <a
              href="#access"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-white px-3 py-3 sm:px-5 text-black hover:bg-zinc-200"
            >
              Request an invite <ArrowRight size={15} />
            </a>
            <a
              href={site.agentsUrl}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/20 px-3 py-3 sm:px-5 hover:border-white/60"
            >
              Sign in to Cloud <ArrowUpRight size={15} />
            </a>
          </div>
        </section>
        <CloudWorkflow />
        <section
          id="access"
          className="grid scroll-mt-16 items-center gap-8 border-t border-white/15 py-16 lg:grid-cols-2 lg:gap-20 lg:py-24"
        >
          <div>
            <h2 className="text-4xl font-medium tracking-[-0.05em]">
              Get access to Cloud
            </h2>
            <p className="mt-4 max-w-lg leading-relaxed text-zinc-400">
              Cloud is invite-only. Request an invitation with your GitHub
              email.
              <span className="hidden lg:inline">
                {" "}
                You can start locally on your Mac while you wait.
              </span>
            </p>
            <div className="mt-5 flex flex-wrap gap-5 text-sm">
              <a href="/download/" className="hidden hover:underline lg:inline">
                Desktop setup →
              </a>
              <a href="/pricing/" className="hover:underline">
                Compare Desktop and Cloud →
              </a>
            </div>
          </div>
          <WaitlistForm />
        </section>
      </main>
      <Footer />
    </>
  );
}
