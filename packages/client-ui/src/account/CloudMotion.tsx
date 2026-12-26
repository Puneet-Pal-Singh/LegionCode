import { useEffect, useRef } from "react";
import { cloudRenderer } from "./cloudGeometry.js";

export function CloudMotion() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let render: ReturnType<typeof cloudRenderer> | undefined;
    let frame = 0, previous = 0, elapsed = 0;
    function draw(now: number) {
      if (!ctx || !element.width || document.hidden) return;
      if (!motion.matches) frame = requestAnimationFrame(draw);
      if (previous && now - previous < 40) return;
      if (previous) elapsed += Math.min(now - previous, 100);
      previous = now;
      render ??= cloudRenderer(ctx);
      ctx.resetTransform();
      ctx.clearRect(0, 0, element.width, element.height);
      const scale = Math.min(element.width * .37, element.height * .415);
      render(elapsed / 1000, scale);
    }
    function resize() {
      cancelAnimationFrame(frame);
      const ratio = Math.min(2, window.devicePixelRatio);
      element.width = Math.round(element.clientWidth * ratio);
      element.height = Math.round(element.clientHeight * ratio);
      previous = 0;
      draw(performance.now());
    }
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    motion.addEventListener("change", resize);
    document.addEventListener("visibilitychange", resize);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", resize);
      motion.removeEventListener("change", resize);
    };
  }, []);
  return <canvas ref={canvas} className="sign-in__artwork" aria-hidden="true" />;
}
