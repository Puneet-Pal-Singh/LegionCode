import { useEffect, useState } from "react";
import { layoutViewport } from "../layoutGeometry.js";

const DEFAULT_LEFT_SIDEBAR_WIDTH = 320;
const MIN_INITIAL_RIGHT_SIDEBAR_WIDTH = 520;
const MIN_RIGHT_SIDEBAR_WIDTH = 320;
const MAX_RIGHT_SIDEBAR_WIDTH = 720;

/** Initial desktop sizing, before an explicit user resize. */
export function getInitialRightSidebarWidth(viewportWidth: number): number {
  const availableWidth = viewportWidth - DEFAULT_LEFT_SIDEBAR_WIDTH;
  return Math.max(
    MIN_INITIAL_RIGHT_SIDEBAR_WIDTH,
    Math.min(MAX_RIGHT_SIDEBAR_WIDTH, Math.round(availableWidth * 0.56)),
  );
}

/** Resize bounds deliberately allow a narrower rail than initial sizing. */
export function clampRightSidebarWidth(width: number): number {
  return Math.max(MIN_RIGHT_SIDEBAR_WIDTH, Math.min(MAX_RIGHT_SIDEBAR_WIDTH, width));
}

/** Follow window changes until the user chooses a width with the divider. */
export function useRightSidebarWidth() {
  const [manual, resize] = useState<number>();
  const [initial, setInitial] = useState(() => getInitialRightSidebarWidth(layoutViewport().width));
  useEffect(() => {
    if (manual !== undefined) return;
    const update = () => setInitial(getInitialRightSidebarWidth(layoutViewport().width));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [manual]);
  return [manual ?? initial, resize] as const;
}
