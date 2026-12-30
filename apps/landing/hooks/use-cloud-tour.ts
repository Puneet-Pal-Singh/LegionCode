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
      const distance = start - container.getBoundingClientRect().top;
      const progress = Math.max(0, Math.min(1, distance / travel));
      container.style.setProperty("--tour-progress", String(progress));

      // The entry and exit already expose the first and last scenes.
      // Give the middle scenes a full interval and filter trackpad jitter.
      const position = progress * (count - 1);
      if (previous >= 0 && Math.abs(position - previous) < 0.54) return;
      const step = Math.round(position);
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
      const space = window.innerHeight - 64;
      const showcase = content.querySelector<HTMLElement>(".cloud-showcase");
      const stacked = window.matchMedia("(width < 48rem)").matches;
      const intro =
        showcase && (stacked || height + 24 > space) ? showcase.offsetTop : 0;
      // Allow a wrapped line in the next panel without unpinning mid-scroll.
      const reserve = stacked && showcase ? 32 : 0;
      container.toggleAttribute(
        "data-unpinned",
        height - intro + reserve > space,
      );
      travel = container.offsetHeight - height;
      if (travel <= 0) {
        travel = 0;
        previous = -1;
        content.style.removeProperty("top");
        container.style.removeProperty("--tour-progress");
        return;
      }
      // When space is tight, let the entire heading pass behind the navbar.
      const padding = Math.round((space - (height - intro)) / 2);
      start = 64 - intro + Math.min(padding, intro ? 12 : 80);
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
