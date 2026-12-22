// A moving camera inside a curved tube. Each mark spans two depths along
// the direction of travel, so nearby points grow into short radial streaks.
const points = Array.from({ length: 880 }, (_, i) => ({
  angle: i * 2.399963,
  distance: (i * 0.754877666) % 1,
  radius: 0.68 + 0.4 * ((i * 0.56984029) % 1),
  weight: 0.45 + 0.65 * ((i * 0.317837) % 1),
}));

export function paintField(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  panX: number,
  panY: number,
) {
  const narrow = width < 640;
  const focal = Math.max(width * 0.43, height * 0.74);
  const originX = width * (narrow ? 0.68 : 0.63) + focal * panX;
  const originY = height * (narrow ? 0.36 : 0.5) + focal * panY;
  const speed = time * 0.033;
  const count = Math.min(
    points.length,
    260 + Math.round((width * height) / 1550),
  );

  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = "round";
  for (let i = 0; i < count; i++) {
    const { angle, distance, radius, weight } = points[i];
    const progress = (distance + speed) % 1;
    const z = 0.6 + 4.6 * (1 - progress) ** 2;
    const turn = angle + 0.065 * time + 0.12 * z;
    const arc = Math.sin(turn * 3 - z * 1.3 - time * 0.44);
    const r = radius + 0.13 * arc;
    const x = r * Math.cos(turn) + 0.17 * Math.sin(z + time * 0.29) - panX;
    const y =
      r * Math.sin(turn) + 0.14 * Math.cos(z * 1.6 + time * 0.24) - panY;
    const scale = focal / z;
    const px = originX + x * scale;
    const py = originY + y * scale;
    if (px < -16 || px > width + 16 || py < -16 || py > height + 16) continue;

    const size = Math.min(3.6, (weight * (4 + 1.3 * arc)) / z);
    const tail = Math.min(size * 1.9, scale - focal / (z + size * 0.0035));
    const fade = Math.min(1, progress * 6, (1 - progress) * 11);
    ctx.globalAlpha = fade * Math.min(1, 0.51 + size * 0.28);
    ctx.strokeStyle = arc > 0.2 ? "#6684ff" : "#4485ff";
    ctx.lineWidth = size;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px - x * tail, py - y * tail);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
