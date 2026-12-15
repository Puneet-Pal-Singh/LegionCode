import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { cloudRenderer } from "./cloudGeometry.js";

export function CloudMotion() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const elapsed = useRef(0);
  const render = useRef<ReturnType<typeof cloudRenderer> | null>(null);
  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    let frame = 0, previous = 0;
    function draw(now: number) {
      if (!ctx || !element.width || document.hidden) return;
      if (playing) frame = requestAnimationFrame(draw);
      if (previous && now - previous < 40) return;
      if (previous) elapsed.current += Math.min(now - previous, 100);
      previous = now;
      render.current ??= cloudRenderer(ctx);
      ctx.resetTransform();
      ctx.clearRect(0, 0, element.width, element.height);
      const scale = Math.min(element.width * .37, element.height * .415);
      render.current(elapsed.current / 1000, scale);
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
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const reduce = () => { if (motion.matches) setPlaying(false); };
    motion.addEventListener("change", reduce);
    document.addEventListener("visibilitychange", resize);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", resize);
      motion.removeEventListener("change", reduce);
    };
  }, [playing]);
  return <>
    <canvas ref={canvas} className="sign-in__artwork" aria-hidden="true" />
    <div className="sign-in__controls">
      <button type="button" aria-label={playing ? "Pause animation" : "Play animation"}
        onClick={() => setPlaying(value => !value)}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
    </div>
  </>;
}
