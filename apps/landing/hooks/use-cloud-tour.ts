import { useEffect, useRef, useState } from "react";

// The page scrolls normally. A pinned stage gets extra travel only when it
// fits below the navigation and the visitor allows motion.
export function useCloudTour(count: number) {
  const track = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [active, select] = useState(0);

  useEffect(() => {
    const container = track.current;
    const content = stage.current;
    if (!container || !content) return;

    // On smaller screens the illustration and its controls can be a screen
    // apart. Keep the chosen step active while the visitor scrolls between them.
    const autoAdvance = window.matchMedia(
      "(min-width: 64rem) and (prefers-reduced-motion: no-preference)",
    );
    let start = 0;
    let travel = 0;
    let previous = -1;
    let frame = 0;

    function update() {
      frame = 0;
      if (!container || !travel) return;
      const fraction = (start - container.getBoundingClientRect().top) / travel;
      const step = Math.max(
        0,
        Math.min(count - 1, Math.floor(fraction * count)),
      );
      if (step === previous) return;
      // A click can skip ahead. Don't rewind that selection on the next
      // pixel of scrolling, or as a result of the accordion resizing.
      const from = previous;
      previous = step;
      select((current) => {
        if (from < 0) return step;
        return step > from ? Math.max(current, step) : Math.min(current, step);
      });
    }

    function onScroll() {
      if (!frame) frame = requestAnimationFrame(update);
    }

    function measure() {
      if (!container || !content) return;
      const height = content.offsetHeight;
      const space = window.innerHeight - 64;
      const fits = space >= height + 24;
      const pin = fits && autoAdvance.matches;
      const distance = Math.min(900, Math.round(space * 0.95));
      const center = Math.round(64 + (space - height) / 2);
      const top = Math.min(center, 64 + distance / 4);
      // Sticky positioning is constrained by the content box, excluding padding.
      container.style.height = pin ? height + distance + "px" : "";
      content.style.top = pin ? top + "px" : "";
      // When the stage cannot pin, keep the chat until the heading
      // reaches the nav. Centering a tall stage skips it on #cloud links.
      travel = !autoAdvance.matches ? 0 : pin ? distance : space * 0.65;
      start = pin ? top : 64 + travel / count;
      onScroll();
    }

    const resize = new ResizeObserver(measure);
    resize.observe(content);
    const visibility = new IntersectionObserver(([entry]) => {
      window.removeEventListener("scroll", onScroll);
      if (entry.isIntersecting) {
        window.addEventListener("scroll", onScroll, { passive: true });
      }
      onScroll();
    });
    visibility.observe(container);
    autoAdvance.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      visibility.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      autoAdvance.removeEventListener("change", measure);
      cancelAnimationFrame(frame);
    };
  }, [count]);

  return { track, stage, active, select };
}
