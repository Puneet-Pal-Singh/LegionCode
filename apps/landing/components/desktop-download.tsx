"use client";

import { useId, useRef } from "react";
import { FaApple } from "react-icons/fa6";
import { X } from "lucide-react";
import { desktopInstaller, desktopRelease } from "@/lib/desktop-release";

export default function DesktopDownload({
  compact = false,
}: {
  compact?: boolean;
}) {
  const guide = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return (
    <>
      <a
        href={desktopInstaller}
        download={desktopRelease.file}
        title="Apple silicon only · Unsigned preview for first installs"
        aria-haspopup="dialog"
        onClick={(event) => {
          if (
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          )
            guide.current?.showModal();
        }}
        className={`items-center justify-center gap-2 rounded-full bg-white font-medium text-black transition-colors hover:bg-zinc-200 ${compact ? "inline-flex min-h-9 px-4" : "hidden h-11 px-5 lg:inline-flex"}`}
      >
        <FaApple aria-hidden size={compact ? 15 : 17} />
        {compact ? "Download LegionCode" : "Download macOS preview"}
      </a>
      <dialog
        ref={guide}
        aria-labelledby={heading}
        className="m-auto w-[min(420px,90vw)] rounded-2xl border border-white/15 bg-[#101113] p-6 text-left text-sm font-normal text-white shadow-2xl backdrop:bg-black/70"
      >
        <form method="dialog" className="float-right">
          <button
            aria-label="Close installation tips"
            className="-mt-2 -mr-2 grid size-9 cursor-pointer place-items-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X size={18} />
          </button>
        </form>
        <p className="mb-3 text-xs text-blue-300">
          Apple silicon · {desktopRelease.size}
        </p>
        <h2 id={heading} className="text-xl font-medium tracking-tight">
          Installing LegionCode
        </h2>
        <p className="mt-3 leading-relaxed text-zinc-300">
          Look for the PKG in your downloads. This unsigned preview is for first
          installs on Apple silicon Macs. You’ll need Node.js and npm to run
          local tasks.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-4">
          <a
            href="/download/"
            className="rounded-full bg-white px-4 py-2.5 font-medium text-black hover:bg-zinc-200"
          >
            Open install guide
          </a>
          <a
            href={desktopInstaller}
            download={desktopRelease.file}
            className="text-zinc-300 hover:underline"
          >
            Download again
          </a>
        </div>
      </dialog>
    </>
  );
}
