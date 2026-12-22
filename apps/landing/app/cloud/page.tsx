import { site } from "@/lib/site";
import { ArrowUpRight } from "lucide-react";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import { CloudWindow } from "@/components/features/cloud-section";
import WaitlistForm from "@/components/cloud/waitlist-form";

export default function CloudPage() {
  return (
    <div className="flex min-h-screen flex-col bg-black font-sans text-zinc-100 antialiased">
      <Header />
      <main className="mx-auto grid w-full max-w-[1376px] flex-1 items-center gap-12 px-5 py-16 sm:px-8 lg:grid-cols-[1fr_1.2fr] lg:gap-16">
        <div className="mx-auto w-full max-w-lg">
          <h1 className="text-5xl font-medium leading-[1.05] tracking-[-0.055em] sm:text-6xl">
            LegionCode Cloud
          </h1>
          <p className="mt-6 mb-8 max-w-md text-lg leading-relaxed text-zinc-400">
            Give each task its own sandbox. Start work from Desktop or the web
            and come back to review changes from any computer.
          </p>
          <a
            href={site.agentsUrl}
            className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-medium text-black hover:bg-zinc-200"
          >
            Sign in to Cloud <ArrowUpRight size={15} />
          </a>
          <div className="mt-10 border-t border-white/15 pt-6">
            <h2 className="mb-3 text-sm font-medium text-zinc-300">
              Cloud is invite-only. Request access with your GitHub email.
            </h2>
            <WaitlistForm />
          </div>
        </div>
        <CloudWindow />
      </main>
      <Footer />
    </div>
  );
}
