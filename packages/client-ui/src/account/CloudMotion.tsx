"use client";

import { useEffect, useRef } from "react";
import { cloudRenderer } from "#cloud-geometry";

export function CloudMotion({ className = "sign-in__artwork" }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let render: ReturnType<typeof cloudRenderer> | undefined;
    let visible = false;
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
      if (!visible || document.hidden) return;
      const ratio = Math.min(2, window.devicePixelRatio);
      element.width = Math.round(element.clientWidth * ratio);
      element.height = Math.round(element.clientHeight * ratio);
      previous = 0;
      draw(performance.now());
    }
    const observer = new ResizeObserver(resize);
    const viewport = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      resize();
    });
    observer.observe(element);
    viewport.observe(element);
    motion.addEventListener("change", resize);
    document.addEventListener("visibilitychange", resize);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.disconnect();
      document.removeEventListener("visibilitychange", resize);
      motion.removeEventListener("change", resize);
    };
  }, []);
  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
