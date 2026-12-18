import { Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Use the usual browser stops, including finer adjustments near 100%.
const stops = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];
const button = "flex h-[28px] min-w-[28px] items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-white disabled:pointer-events-none disabled:opacity-40";

// Stay anchored to the viewport even inside a blurred or clipped native dialog.
function showControls(node: HTMLDivElement | null) {
  node?.showPopover();
}

function nextZoom(percent: number, direction: "in" | "out" | "reset") {
  if (direction === "reset") return 100;
  return direction === "in"
    ? stops.find(value => value > percent)
    : stops.filter(value => value < percent).at(-1);
}

export function DesktopZoomControls() {
  const [notice, setNotice] = useState<{ percent: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const current = useRef(100);

  const adjust = useCallback((direction: "in" | "out" | "reset") => {
    const percent = nextZoom(current.current, direction) ?? current.current;
    window.desktop.setWindowZoom(percent);
    current.current = percent;
    setNotice({ percent });
  }, []);

  useEffect(() => {
    current.current = window.desktop.getWindowZoom();
    // View menu actions can change the native zoom without a key event.
    function onResize() {
      const percent = window.desktop.getWindowZoom();
      if (percent === current.current) return;
      current.current = percent;
      setNotice({ percent });
    }
    function onKey(event: KeyboardEvent) {
      const modifier = navigator.platform.startsWith("Mac") ? event.metaKey : event.ctrlKey;
      if (!modifier || event.altKey || event.isComposing || (event.metaKey && event.ctrlKey)) return;
      const direction = event.key === "+" || event.key === "=" ? "in"
        : event.key === "-" ? "out" : event.key === "0" ? "reset" : null;
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      adjust(direction);
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [adjust]);

  useEffect(() => {
    if (!notice || hovered || focused) return;
    const timer = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(timer);
  }, [notice, hovered, focused]);

  if (!notice) return null;
  const { percent } = notice;
  return createPortal(
    <div ref={showControls} popover="manual" role="group" aria-label="Window zoom"
      style={{ zoom: 100 / percent }}
      className="fixed top-[5px] right-[8px] bottom-auto left-auto m-0 flex h-[44px] items-center rounded-full border border-white/10 bg-[var(--lc-color-surface)] py-0 pr-[8px] pl-[12px] text-[12px] text-white shadow-xl select-none"
      onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
      onMouseDown={event => event.preventDefault()}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <span aria-live="polite" className="mr-1 w-[44px] text-center font-medium tabular-nums">{percent}%</span>
      <button type="button" className={button} aria-label="Zoom out" disabled={!nextZoom(percent, "out")} onClick={() => adjust("out")}>
        <Minus size={15} aria-hidden="true" />
      </button>
      <button type="button" className={button} aria-label="Zoom in" disabled={!nextZoom(percent, "in")} onClick={() => adjust("in")}>
        <Plus size={15} aria-hidden="true" />
      </button>
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-white/10" />
      <button type="button" className={button + " px-2.5"} disabled={percent === 100} onClick={() => adjust("reset")}>Reset</button>
    </div>,
    document.querySelector("dialog:modal") ?? document.body,
  );
}
