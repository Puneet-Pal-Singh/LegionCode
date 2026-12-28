"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

const WorkspacePlayground = dynamic(() => import("./workspace-playground"), {
  ssr: false,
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
      {layout && <WorkspacePlayground compact={layout === "compact"} />}
    </div>
  );
}
