"use client";

import { Pause, Play } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { GetStarted } from "./landing-hero";
import { createField } from "./particle-field";

export default function DownloadScene() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef({ x: 0, y: 0, open: 0 });
  const [paused, setPaused] = useState(false);
  const field = useRef<ReturnType<typeof createField> | null>(null);
  const camera = useRef({ time: 0, x: 0, y: 0, open: 0 });

  useEffect(() => {
    const surface = canvas.current;
    const ctx = surface?.getContext("2d");
    if (!surface || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let visible = false;
    let frame = 0;
    let last = 0;
    const viewPoint = camera.current;

    const draw = (now: number) => {
      const moving = !paused && !reduced.matches;
      if (moving) frame = requestAnimationFrame(draw);
      if (last && now - last < 1000 / 30 - 1) return;
      const dt = moving && last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      viewPoint.time += dt;
      const follow = 1 - Math.exp(-dt * 4);
      viewPoint.x += (pointer.current.x - viewPoint.x) * follow;
      viewPoint.y += (pointer.current.y - viewPoint.y) * follow;
      viewPoint.open +=
        (pointer.current.open - viewPoint.open) * (1 - Math.exp(-dt * 2.6));
      field.current ??= createField(ctx);
      field.current(width, height, viewPoint);
    };

    function update() {
      cancelAnimationFrame(frame);
      last = 0;
      if (visible && !document.hidden && width && height)
        draw(performance.now());
    }

    const size = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      const scale = Math.min(window.devicePixelRatio, 2);
      surface.width = Math.round(width * scale);
      surface.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      update();
    });
    const view = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    size.observe(surface);
    view.observe(surface);
    document.addEventListener("visibilitychange", update);
    reduced.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      view.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduced.removeEventListener("change", update);
    };
  }, [paused]);

  function steer(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current = {
      x: (event.clientX - rect.left) / rect.width - 0.5,
      y: (event.clientY - rect.top) / rect.height - 0.5,
      open: 1,
    };
  }

  const Icon = paused ? Play : Pause;
  return (
    <section
      id="download"
      aria-labelledby="download-heading"
      className="relative isolate scroll-mt-16 overflow-hidden border-t border-white/10 bg-black"
    >
      <div className="relative mx-auto flex max-w-[1312px] flex-col items-center px-5 pb-20 sm:px-10 md:min-h-[clamp(440px,46vw,660px)] md:flex-row md:py-12">
        <canvas
          ref={canvas}
          aria-hidden="true"
          onPointerDown={steer}
          onPointerMove={steer}
          onPointerLeave={() => {
            pointer.current = { x: 0, y: 0, open: 0 };
          }}
          className="-mx-5 aspect-[1.25] w-[105%] md:absolute md:inset-y-0 md:right-0 md:m-0 md:h-full md:w-[48%] min-[860px]:w-[52%] lg:w-[59%]"
        />
        <div className="relative w-full md:w-auto">
          <h2
            id="download-heading"
            className="text-[clamp(2.375rem,4vw,4.25rem)] leading-[1.03] font-[480] tracking-[-0.055em] text-white"
          >
            Get started with
            <br />
            LegionCode
          </h2>
          <GetStarted align="left" />
        </div>
        <button
          type="button"
          aria-label={paused ? "Play animation" : "Pause animation"}
          onClick={() => setPaused(!paused)}
          className="absolute right-5 bottom-5 grid size-9 cursor-pointer place-items-center rounded-full border border-white/15 bg-black text-zinc-400 hover:border-white/40 hover:text-white motion-reduce:hidden sm:right-10 sm:bottom-8"
        >
          <Icon size={14} />
        </button>
      </div>
    </section>
  );
}
