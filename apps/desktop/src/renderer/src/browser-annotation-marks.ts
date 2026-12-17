import type { BrowserPoint, BrowserRegion } from "../../shared/browser-annotation";

export type BrowserStroke = readonly BrowserPoint[];

export const browserMarkColor = "#568dff";
export const browserStrokeLimit = 8;

export function regionBetween(start: BrowserPoint, end: BrowserPoint): BrowserRegion {
  return {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y),
  };
}

export function drawingBounds(strokes: readonly BrowserStroke[]): BrowserRegion | null {
  if (!strokes.length) return null;
  let x = 1;
  let y = 1;
  let right = 0;
  let bottom = 0;
  for (const stroke of strokes) {
    for (const point of stroke) {
      x = Math.min(x, point.x);
      y = Math.min(y, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
  }
  return { x, y, width: right - x, height: bottom - y };
}

export function addStrokePoint(stroke: BrowserStroke, point: BrowserPoint): BrowserStroke {
  const last = stroke.at(-1);
  if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.002) return stroke;
  const samples = stroke.length >= 120 ? stroke.filter((_, index) => index % 2 === 0) : stroke;
  return [...samples, point];
}

export function nearStroke(stroke: BrowserStroke, point: BrowserPoint, width: number, height: number): boolean {
  const radiusSquared = 12 ** 2;
  return stroke.some((end, index) => {
    const start = stroke[index - 1] ?? end;
    const dx = (end.x - start.x) * width;
    const dy = (end.y - start.y) * height;
    const x = (point.x - start.x) * width;
    const y = (point.y - start.y) * height;
    const lengthSquared = dx ** 2 + dy ** 2;
    const closest = lengthSquared ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared)) : 0;
    return (x - closest * dx) ** 2 + (y - closest * dy) ** 2 <= radiusSquared;
  });
}

export function strokePoints(stroke: BrowserStroke, scale: number, sampleLimit = stroke.length): string {
  const step = Math.max(1, Math.ceil((stroke.length - 1) / Math.max(1, sampleLimit - 1)));
  return stroke.filter((_, index) => index % step === 0 || index === stroke.length - 1)
    .map(({ x, y }) => `${Math.round(x * scale)},${Math.round(y * scale)}`).join(" ");
}
