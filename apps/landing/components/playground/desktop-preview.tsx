"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

const WorkspacePlayground = dynamic(() => import("./workspace-playground"), {
  ssr: false,
});

export default function DesktopPreview() {
  const frame = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState(false);

  // Let the layout breakpoint decide when to load the desktop demo.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setEnabled(entry.contentRect.width > 0);
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      id="workspace"
      ref={frame}
      className="mx-auto hidden h-[clamp(724px,54vw,860px)] max-w-[1760px] scroll-mt-20 px-8 lg:block xl:px-12 2xl:px-16"
    >
      {enabled && <WorkspacePlayground />}
    </div>
  );
}
