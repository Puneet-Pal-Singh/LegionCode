import { ArrowUpRight, ChevronDown } from "lucide-react";
import DesktopDownload from "@/components/desktop-download";
import Header from "@/components/layout/header";
import Footer from "@/components/layout/footer";
import {
  desktopRelease as release,
  desktopReleaseNotes,
} from "@/lib/desktop-release";

export const metadata = {
  title: "Mac install guide",
  description:
    "Verify the Apple silicon installer, set up local execution and connect your first coding agent.",
  alternates: { canonical: "/download/" },
};

export default function InstallGuide() {
  return (
    <>
      <Header />
      <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8 sm:py-20">
        <h1 className="text-4xl font-medium tracking-[-0.05em] sm:text-5xl">
          Install LegionCode on your Mac
        </h1>
        <p className="mt-4 text-lg text-zinc-400">
          You’ll need an Apple silicon Mac (M1 or newer), Node.js and npm.
        </p>
        <div className="my-8 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
          <DesktopDownload />
          <a
            className="inline-flex items-center gap-1 text-zinc-300 hover:underline"
            href={desktopReleaseNotes}
          >
            {release.tag} · {release.size} <ArrowUpRight size={15} />
          </a>
        </div>
        <ol className="divide-y divide-white/15 border-y border-white/15 text-zinc-300 leading-relaxed [&>li]:relative [&>li]:py-7 [&>li]:pl-10 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-medium [&_h2]:tracking-tight [&_h2]:text-white [&_span]:absolute [&_span]:left-0 [&_span]:font-mono [&_span]:text-sm [&_span]:leading-7 [&_span]:text-blue-300">
          <li>
            <span aria-hidden>01</span>
            <h2>Check the installer</h2>
            <p>
              This preview is unsigned and unnotarized. Use a disposable profile
              for a first install only. It can’t upgrade or repair an existing
              installation. macOS may block it.
            </p>
            <details className="group mt-4 text-sm">
              <summary className="inline-flex cursor-pointer items-center gap-2 text-white hover:underline">
                Verify the SHA-256 checksum
                <ChevronDown size={16} className="group-open:rotate-180" />
              </summary>
              <p className="mt-4">
                In Terminal, run this command from the folder containing the
                PKG.
              </p>
              <code className="my-3 block select-all break-all rounded-lg bg-zinc-900 p-3">
                shasum -a 256 {release.file}
              </code>
              <p>Only install if the first 64 characters match this value.</p>
              <code className="mt-3 block select-all break-all text-blue-200">
                {release.sha256}
              </code>
            </details>
          </li>
          <li>
            <span aria-hidden>02</span>
            <h2>Install and set up local execution</h2>
            Open the PKG to install LegionCode and its local service. Launch
            LegionCode from Applications. Choose{" "}
            <strong>File → Set Up Local Execution</strong>, select Node.js and
            npm, then authorize setup.
          </li>
          <li>
            <span aria-hidden>03</span>
            <h2>Start your first chat</h2>
            Open a project you trust. In Settings, connect a coding agent or add
            a provider key. Start a new chat and select a model.
            <a
              href="/docs/providers/#connect-a-coding-agent"
              className="mt-3 flex w-fit items-center gap-1 text-sm text-white hover:underline"
            >
              Connect a coding agent <ArrowUpRight size={15} />
            </a>
          </li>
        </ol>
        <a
          href="/docs/local-development/#build-desktop"
          className="mt-6 inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-white"
        >
          Build from source <ArrowUpRight size={15} />
        </a>
      </main>
      <Footer />
    </>
  );
}
