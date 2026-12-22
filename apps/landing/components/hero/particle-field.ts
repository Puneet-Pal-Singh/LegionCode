// A single band passes over and under itself three times. Give every grain
// a permanent place across the band, including a loose halo around the folds.
export function createField(ctx: CanvasRenderingContext2D) {
  const { cos, sin, PI } = Math;
  const grains = Array.from({ length: 38000 }, () => {
    const haze = Math.random() ** 5;
    return {
      phase: Math.random() * PI * 2,
      across: Math.random() * 2 - 1,
      offset: (Math.random() - 0.5) * (0.015 + 0.66 * haze),
      size: 0.68 + 1.5 * Math.random() ** 3,
      opacity: (1 - 0.76 * haze) * (0.4 + 0.6 * Math.random()),
    };
  });

  return function paint(
    width: number,
    height: number,
    camera: { time: number; x: number; y: number; open: number },
  ) {
    const { time, open } = camera;
    const knot = 1 - open;
    const scale = Math.min(width * 0.34, height * 0.37);
    const count = Math.min(grains.length, Math.round(scale * 160));
    const yaw = 0.42 * sin(time * 0.31 + 0.45) + 1.15 * camera.x;
    const pitch = 0.74 + 0.38 * knot * sin(time * 0.37 + 0.7) - 1.15 * camera.y;
    const roll = -0.42 + 0.25 * sin(time * 0.21);
    const cy = cos(yaw),
      sy = sin(yaw);
    const cp = cos(pitch),
      sp = sin(pitch);
    const cr = cos(roll),
      sr = sin(roll);
    // As the pointer enters, unwind the knot into two orbiting waves.
    const spread = knot * (0.225 + 0.09 * cos(time * 0.39));
    const rise = 0.38 - 0.27 * open;
    const grainScale = Math.min(1.15, Math.sqrt(scale / 200));
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#f0f4ff";
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < count; i++) {
      const p = grains[i];
      const v = p.across;
      const u = p.phase + time * (0.117 + 0.022 * v);
      const loop = 3 * u + time * 0.42;
      const twist = 3 * u - time * 0.35 + v * 2.3;
      const fold = v * 0.31 + 0.085 * sin(twist * 2 + time * 0.45);
      const radius =
        0.62 + open * 0.21 + spread * cos(loop) + fold * cos(twist) + p.offset;
      const x = radius * cos(2 * u);
      const y = radius * sin(2 * u);
      const z = rise * sin(loop) + fold * sin(twist) - p.offset;

      // Rotate the whole volume, then project each grain through the camera.
      const side = x * cy + z * sy;
      const back = z * cy - x * sy;
      const up = y * cp - back * sp;
      const depth = back * cp + y * sp;
      const perspective = 4.2 / (4.2 - depth);
      const px = width * 0.5 + (side * cr - up * sr) * scale * perspective;
      const py = height * 0.5 + (side * sr + up * cr) * scale * perspective;
      const light = 0.51 + 0.42 * depth + 0.19 * cos(twist + time * 0.67);
      // Dissolve stray grains before they hit the edges at steep angles.
      const edge = Math.min(px, width - px, py, height - py);
      if (edge <= 0) continue;
      ctx.globalAlpha =
        Math.min(1, edge / (scale * 0.15)) *
        Math.max(0.04, Math.min(1, light * p.opacity));
      const size = p.size * perspective * grainScale;
      ctx.fillRect(px, py, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  };
}
