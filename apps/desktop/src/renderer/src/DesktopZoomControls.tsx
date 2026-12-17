import { Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";

const DISMISS_DELAY_MS = 3000;

export function DesktopZoomControls() {
  const [factor, setFactor] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);

  useEffect(() => {
    let previous = window.desktop.getZoomFactor();
    const onResize = () => {
      // Page zoom changes the CSS viewport. Ordinary window resizes leave the factor unchanged.
      const current = window.desktop.getZoomFactor();
      if (current === previous) return;
      previous = current;
      setFactor(current);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (factor === null || hovered || keyboardFocused) return;
    const timer = window.setTimeout(() => setFactor(null), DISMISS_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [factor, hovered, keyboardFocused]);

  const percentage = factor === null ? null : Math.round(factor * 100);
  const atActualSize = factor === 1;
  return <>
    <span className="sr-only" role="status">{percentage === null ? "" : `Zoom ${percentage}%`}</span>
    {percentage !== null ? (
      <div className="desktop-zoom-controls" role="group" aria-label="Zoom controls"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocusCapture={(event) => setKeyboardFocused(event.target.matches(":focus-visible"))}
        onBlurCapture={() => setKeyboardFocused(false)}
      >
        <span className="desktop-zoom-value" aria-hidden="true">{percentage}%</span>
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => window.desktop.changeZoom("out")}>
          <Minus size={16} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => window.desktop.changeZoom("in")}>
          <Plus size={16} aria-hidden="true" />
        </button>
        <span className="desktop-zoom-divider" aria-hidden="true" />
        <button type="button" className="desktop-zoom-reset" aria-label="Reset zoom" aria-disabled={atActualSize}
          onClick={() => { if (!atActualSize) window.desktop.changeZoom("reset"); }}>
          Reset
        </button>
      </div>
    ) : null}
  </>;
}
