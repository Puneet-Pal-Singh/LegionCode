"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

function WorkspaceLoading() {
  return (
    <div
      role="status"
      className="flex h-full overflow-hidden rounded-2xl border border-white/20 bg-black text-sm text-zinc-400"
    >
      <span className="sr-only">Loading the desktop demo</span>
      <div
        aria-hidden
        className="hidden w-[clamp(248px,22vw,340px)] border-r border-white/10 p-5 min-[980px]:block"
      >
        <div className="mb-10 h-5 w-28 rounded bg-zinc-800" />
        {[1, 2, 3, 4].map((row) => (
          <div key={row} className="mb-5 h-16 rounded-lg bg-zinc-900" />
        ))}
      </div>
      <div aria-hidden className="flex-1">
        <div className="flex h-12 items-center border-b border-white/10 px-5">
          LegionCode
        </div>
        <div className="m-6 ml-auto h-24 w-4/5 rounded-2xl bg-zinc-900" />
        <div className="mx-6 h-3 w-2/3 rounded bg-zinc-800" />
        <div className="m-6 h-3 w-1/2 rounded bg-zinc-800" />
      </div>
      <div
        aria-hidden
        className="w-[37%] min-w-[310px] border-l border-white/10 bg-[#0c0c0e]"
      >
        <div className="flex h-12 items-center border-b border-white/10 px-5">
          Browser
        </div>
        <div className="m-6 h-56 rounded-lg bg-zinc-900" />
      </div>
    </div>
  );
}

const WorkspacePlayground = dynamic(() => import("./workspace-playground"), {
  ssr: false,
  loading: WorkspaceLoading,
});

export default function DesktopPreview() {
  const frame = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<"compact" | "wide" | null>(null);

  // Let the layout breakpoint decide when to load the desktop demo.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect;
      // The sidebar, chat and review pane need about 940px together.
      setLayout(width === 0 ? null : width < 940 ? "compact" : "wide");
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      id="workspace"
      ref={frame}
      className="mx-auto hidden h-[clamp(724px,54vw,860px)] max-w-[1760px] scroll-mt-20 px-5 md:block lg:px-8 xl:px-12 2xl:px-16"
    >
      {layout ? (
        <WorkspacePlayground compact={layout === "compact"} />
      ) : (
        <WorkspaceLoading />
      )}
    </div>
  );
}
