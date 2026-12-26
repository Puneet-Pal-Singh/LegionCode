import { ArrowUpRight, ChevronDown } from "lucide-react";
import { FaApple } from "react-icons/fa6";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import { site } from "@/lib/site";
import DesktopChip from "./desktop-chip";

export const metadata = {
  title: "Download for macOS",
  description:
    "Get LegionCode Desktop for Apple silicon. Check requirements, verify the installer and set up local execution.",
  alternates: { canonical: "/download/" },
};

// Pin the evaluated package. GitHub's release order is not preview version order.
const release = {
  tag: "v0.1.0-preview.13",
  file: "LegionCode.Native.Setup-0.1.0-arm64.pkg",
  size: "156.5 MB",
  sha256: "386230d2aff0631c93b55fd2b583ab173654b5d5a0dc5a7bc7b437e0d41554e4",
};
const notes = `${site.desktopReleases}/tag/${release.tag}`;

const steps = [
  [
    "Install the package",
    "Open the PKG to install LegionCode Desktop and its local execution service. macOS may block this unsigned preview.",
  ],
  [
    "Set up local execution",
    "Open LegionCode from Applications. Choose File → Set Up Local Execution, select Node.js and npm, then authorize setup.",
  ],
  [
    "Start a local chat",
    "Open a project you trust, connect a provider in Settings and choose a model. You can work locally without a Cloud invitation.",
  ],
];

export default function DownloadPage() {
  return (
    <>
      <Header />
      <main className="mx-auto max-w-[1248px] px-5 sm:px-8">
        <section className="grid items-center gap-6 py-12 md:grid-cols-[1.1fr_1fr] md:py-20 lg:py-24">
          <div>
            <p className="mb-5 font-mono text-sm text-blue-300">
              {release.tag}
            </p>
            <h1 className="text-[clamp(2.75rem,5.6vw,5rem)] leading-[1.04] font-medium tracking-[-0.06em]">
              LegionCode
              <br />
              for macOS
            </h1>
            <p className="mt-6 text-base text-zinc-200 sm:text-lg">
              Apple silicon (M1 or newer) ·{" "}
              <span className="whitespace-nowrap">Node.js and npm</span>
            </p>
            <p className="mt-3 max-w-md leading-relaxed text-zinc-400">
              First installs only. This unsigned, unnotarized preview can’t
              upgrade or repair an existing installation. Use a disposable
              profile for evaluation.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-4 text-sm font-medium">
              <a
                className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-black hover:bg-zinc-200"
                href={`${site.desktopReleases}/download/${release.tag}/${release.file}`}
              >
                <FaApple aria-hidden size={17} /> Download PKG · {release.size}
              </a>
              <a
                className="inline-flex items-center gap-1 text-zinc-200 hover:underline"
                href={notes}
              >
                Release notes <ArrowUpRight size={16} />
              </a>
            </div>
          </div>
          <div className="mx-auto w-full max-w-[300px] md:max-w-none">
            <DesktopChip />
          </div>
        </section>
        <section className="border-t border-white/15 py-12 md:py-16">
          <h2 className="text-3xl font-medium tracking-[-0.04em] sm:text-4xl">
            Your first run
          </h2>
          <ol className="mt-9 grid gap-8 md:grid-cols-3 md:gap-12">
            {steps.map(([title, body], i) => (
              <li key={title}>
                <h3 className="flex items-center gap-3 text-lg font-medium tracking-tight">
                  <span className="font-mono text-sm text-blue-300">
                    0{i + 1}
                  </span>
                  {title}
                </h3>
                <p className="mt-3 text-[15px] leading-relaxed text-zinc-400">
                  {body}
                </p>
              </li>
            ))}
          </ol>
        </section>
        <details className="group border-y border-white/15 py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between font-medium [&::-webkit-details-marker]:hidden">
            Verify the installer{" "}
            <ChevronDown size={18} className="group-open:rotate-180" />
          </summary>
          <p className="mt-4 text-zinc-400">
            In the download folder, run this command and compare the result with
            the published SHA-256 digest.
          </p>
          <code className="my-4 block break-all text-sm">
            shasum -a 256 {release.file}
          </code>
          <code className="block select-all break-all text-sm text-blue-200">
            {release.sha256}
          </code>
        </details>
        <div className="flex flex-wrap gap-x-7 gap-y-4 py-10 text-sm text-zinc-300">
          <a
            href="/docs/local-development/#build-desktop"
            className="hover:underline"
          >
            Build from source ↗
          </a>
          <a href={site.desktopReleases} className="hover:underline">
            All releases ↗
          </a>
          <a href="/cloud/" className="hover:underline">
            Explore Cloud access ↗
          </a>
        </div>
      </main>
      <Footer />
    </>
  );
}
