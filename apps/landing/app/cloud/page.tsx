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
      <main className="mx-auto grid w-full max-w-[1248px] flex-1 items-center gap-12 px-5 py-16 sm:px-8 lg:grid-cols-[1fr_1.2fr] lg:gap-16">
        <div className="mx-auto w-full max-w-lg">
          <h1 className="text-5xl font-medium leading-[1.05] tracking-[-0.055em] sm:text-6xl">
            Get access to LegionCode Cloud
          </h1>
          <p className="mt-6 mb-8 max-w-md text-lg leading-relaxed text-zinc-400">
            Run coding agents in their own sandboxes, straight from your
            browser. Enter your GitHub email to join the private alpha.
          </p>
          <WaitlistForm />
          <a
            href={site.agentsUrl}
            className="mt-6 inline-flex items-center gap-1 text-sm text-zinc-300 hover:text-white"
          >
            Already invited? Sign in <ArrowUpRight size={15} />
          </a>
        </div>
        <CloudWindow />
      </main>
      <Footer />
    </div>
  );
}
