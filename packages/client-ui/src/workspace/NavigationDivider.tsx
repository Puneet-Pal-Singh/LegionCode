import { useLayoutEffect, useRef, useState } from "react";
import { layoutScale } from "../layoutGeometry.js";

const key = "legioncode.navigation.width";
const initial = 320;
const min = 200;
const max = 520;
const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));

function readWidth() {
  try {
    const width = Number(localStorage.getItem(key));
    if (Number.isFinite(width) && width > 0) return clamp(width);
  } catch { /* Device storage is optional. */ }
  return initial;
}

export function useNavigationWidth(open: boolean) {
  const [width, setWidth] = useState(readWidth);
  useLayoutEffect(() => { if (open) setWidth(readWidth()); }, [open]);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const commit = (next: number) => {
    setWidth(clamp(next));
    try { localStorage.setItem(key, String(clamp(next))); }
    catch { /* The current frame still keeps its width. */ }
  };
  const divider = open && (
    <div role="separator" aria-label="Resize project sidebar" aria-orientation="vertical"
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} tabIndex={0}
      className="absolute inset-y-0 -right-1 z-50 w-2 cursor-col-resize touch-none select-none hover:bg-white/15 focus-visible:bg-white/20 active:bg-white/20"
      onDoubleClick={() => commit(initial)}
      onKeyDown={event => {
        const step = event.shiftKey ? 32 : 8;
        const target = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max, Enter: initial }[event.key];
        if (typeof target !== "number") return;
        event.preventDefault();
        commit(target);
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.id === event.pointerId) setWidth(clamp(start.width + (event.clientX - start.x) / layoutScale()));
      }}
      onLostPointerCapture={event => {
        if (drag.current?.id !== event.pointerId) return;
        drag.current = null;
        commit(width);
      }} />
  );
  return { width, divider };
}
