import { ArrowUpRight, ChevronDown } from "lucide-react";
import { FaApple } from "react-icons/fa6";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import { site } from "@/lib/site";
import {
  desktopInstaller,
  desktopRelease as release,
  desktopReleaseNotes,
} from "@/lib/desktop-release";
import DesktopChip from "./desktop-chip";

export const metadata = {
  title: "Download for macOS",
  description:
    "Get LegionCode Desktop for Apple silicon. Check requirements, verify the installer and set up local execution.",
  alternates: { canonical: "/download/" },
};

const steps = [
  [
    "Install the package",
    "Verify the download, then open the PKG to install LegionCode and its local service. macOS may block this preview.",
  ],
  [
    "Set up local execution",
    "Open LegionCode from Applications. Choose File → Set Up Local Execution, select Node.js and npm, then authorize setup.",
  ],
  [
    "Connect an agent",
    "Open a project you trust. In Settings, connect a coding agent or add a provider key. Start a chat and choose a model.",
  ],
];

export default function DownloadPage() {
  return (
    <>
      <Header />
      <main className="mx-auto max-w-[1248px] px-5 sm:px-8">
        <section className="grid items-center gap-6 py-12 md:grid-cols-[1.1fr_1fr] md:py-16 lg:py-20">
          <div>
            <p className="mb-4 text-sm font-medium text-blue-300">
              Desktop preview · {release.tag}
            </p>
            <h1 className="text-[clamp(2.75rem,5.6vw,5rem)] leading-[1.04] font-medium tracking-[-0.06em]">
              LegionCode
              <br />
              for macOS
            </h1>
            <p className="mt-5 max-w-md text-pretty leading-relaxed text-zinc-300 sm:text-lg">
              Desktop is free. Use your own subscription or API key to run
              agents on your Mac without a Cloud invitation.
            </p>
            <p className="mt-5 text-sm font-medium text-white">
              Apple silicon (M1 or newer) · Node.js and npm
            </p>
            <p className="mt-2 max-w-md text-pretty text-sm leading-relaxed text-zinc-400">
              First installs only. This unsigned, unnotarized preview can’t
              upgrade or repair an existing installation. Use a disposable
              profile for evaluation.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-4 text-sm font-medium">
              <a
                className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-black hover:bg-zinc-200"
                href={desktopInstaller}
                download={release.file}
              >
                <FaApple aria-hidden size={17} /> Download PKG · {release.size}
              </a>
              <a
                className="inline-flex items-center gap-1 text-zinc-200 hover:underline"
                href={desktopReleaseNotes}
              >
                Release notes <ArrowUpRight size={16} />
              </a>
            </div>
          </div>
          <div className="mx-auto hidden w-full md:block">
            <DesktopChip />
          </div>
        </section>
        <details className="group border-t border-white/15 py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between font-medium [&::-webkit-details-marker]:hidden">
            Verify the download (SHA-256)
            <ChevronDown size={18} className="group-open:rotate-180" />
          </summary>
          <p className="mt-4 text-zinc-400">
            In Terminal, open the folder containing the PKG and run this
            command. Compare the first 64 characters with the checksum below. If
            they differ, do not install the package.
          </p>
          <code className="my-4 block select-all break-all rounded-lg bg-zinc-900 p-4 text-sm">
            shasum -a 256 {release.file}
          </code>
          <code className="block select-all break-all text-sm text-blue-200">
            {release.sha256}
          </code>
        </details>
        <section className="border-t border-white/15 py-10 md:py-12">
          <h2 className="text-3xl font-medium tracking-[-0.04em] sm:text-4xl">
            Get started on your Mac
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
        <div className="flex flex-wrap gap-x-7 gap-y-4 border-t border-white/15 py-8 text-sm text-zinc-300">
          <a
            href="/docs/providers/#connect-a-coding-agent"
            className="hover:underline"
          >
            Connect an agent ↗
          </a>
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
