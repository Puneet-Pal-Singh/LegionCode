import { type CSSProperties, useEffect, useRef, useState } from "react";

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
      // CSS reserves the scroll distance before the browser follows hash links.
      const height = content.offsetHeight;
      travel = container.offsetHeight - height;
      if (travel <= 0) {
        travel = 0;
        previous = -1;
        content.style.removeProperty("top");
        return;
      }
      // When space is tight, let the entire heading pass behind the navbar.
      const space = window.innerHeight - 64;
      const showcase = content.querySelector<HTMLElement>(".cloud-showcase");
      const intro = showcase && height + 48 > space ? showcase.offsetTop : 0;
      const padding = Math.round((space - (height - intro)) / 2);
      start = 64 - intro + Math.min(padding, intro ? 12 : travel / count / 2);
      content.style.top = start + "px";
      onScroll();
    }

    const resize = new ResizeObserver(measure);
    resize.observe(content);
    resize.observe(container);
    const visibility = new IntersectionObserver(([entry]) => {
      window.removeEventListener("scroll", onScroll);
      if (entry.isIntersecting) {
        window.addEventListener("scroll", onScroll, { passive: true });
      }
      onScroll();
    });
    visibility.observe(container);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      visibility.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      cancelAnimationFrame(frame);
    };
  }, [count]);

  const trackStyle = { "--tour-steps": count } as CSSProperties;
  return { track, trackStyle, stage, active, select };
}
