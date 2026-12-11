import { useRef, useState, type ReactNode } from "react";
import { Resizer } from "./Resizer.js";

const DEFAULT_RAIL_WIDTH = 320;
const MIN_RAIL_WIDTH = 240;
const MAX_RAIL_WIDTH = 520;

interface ResizableWorkspaceRailProps {
  children: ReactNode;
  placement: "left" | "right";
  className?: string;
  minWidth?: number;
}

export function ResizableWorkspaceRail({
  children,
  placement,
  className = "",
  minWidth = MIN_RAIL_WIDTH,
}: ResizableWorkspaceRailProps) {
  const rail = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(DEFAULT_RAIL_WIDTH);
  const resize = (delta: number) => {
    if (rail.current) setWidth(Math.max(minWidth, Math.min(MAX_RAIL_WIDTH, rail.current.offsetWidth + delta)));
  };

  return (
    <aside
      ref={rail}
      className={`relative flex shrink-0 overflow-hidden bg-black ${
        placement === "left" ? "border-r" : "border-l"
      } border-zinc-800 ${className}`}
      style={{ width }}
    >
      <Resizer
        side={placement === "left" ? "left" : "right"}
        onResize={resize}
      />
      <div className="flex min-w-0 flex-1 bg-black">{children}</div>
    </aside>
  );
}
