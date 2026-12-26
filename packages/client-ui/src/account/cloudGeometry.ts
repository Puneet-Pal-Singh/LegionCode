// A moving volume of dust. Each filament has depth, a drifting centerline
// and its own eddies. The dispersed outer particles give it a soft edge.
type Grain = { along: number; across: number; seed: number; scatter: number; size: number };

function filaments(rows: number, columns: number) {
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_, col): Grain => ({
      along: col * 2 / columns - 1,
      across: row * 2 / rows - 1,
      seed: Math.random(),
      scatter: Math.random() ** 4,
      size: .003 + .005 * Math.random(),
    })));
}

export function cloudRenderer(ctx: CanvasRenderingContext2D) {
  const dust = filaments(106, 236);
  const { sin, cos, abs } = Math;
  return (time: number, scale: number) => {
    const t = time * .56;
    const yaw = .3 * sin(.75 * t);
    const c = cos(yaw), s = sin(yaw);
    const pitch = .28 + .13 * sin(t);
    const a = cos(pitch), b = sin(pitch);
    const width = 1.19;
    const brightness = .92 + .08 * sin(t);
    ctx.setTransform(scale, 0, 0, scale, ctx.canvas.width / 2, ctx.canvas.height * .45);
    ctx.globalCompositeOperation = "lighter";

    function drift(p: Grain) {
      const u = p.along, v = p.across;
      const falloff = 1 - u * u;
      const haze = (p.seed - .5) * (.023 + .47 * p.scatter);
      const sweep = u * 4.3 - t + v * 1.35;
      const swell = sin(sweep + .82 * sin(2.9 * u + v * 3 + t * .58));
      const curl = v * 3.8 + 2 * u + t * .64 + 1.14 * swell;
      const radius = (.21 + .11 * sin(4.1 * u + t * .72) + .07 * cos(5 * v - t)) * falloff;
      const x = u * width + .12 * falloff * sin(curl + t) + haze * .65 + .08 * sin(t + v * 2);
      const y = -.13 * u + falloff * (.24 * swell + .083 * sin(7 * u - 4 * v - t))
        + radius * cos(curl) + .16 * v + haze;
      const z = .34 * v + radius * sin(curl) + .14 * cos(sweep) - haze;
      const depth = z * c - x * s;
      return {
        x: x * c + z * s,
        y: y * a + depth * b,
        depth: depth * a - y * b,
        alpha: Math.min(.96, Math.max(.015, falloff * (1 - .65 * abs(v))
          * (.56 + .25 * sin(curl) + .24 * depth) * brightness)),
      };
    }

    ctx.fillStyle = "#fff";
    for (const row of dust) {
      for (const grain of row) {
        const p = drift(grain);
        const size = grain.size * (1 + .39 * p.depth);
        ctx.globalAlpha = p.alpha;
        ctx.fillRect(p.x, p.y, size, size);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  };
}
