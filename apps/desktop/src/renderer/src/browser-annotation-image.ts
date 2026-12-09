import type { BrowserRegion } from "../../shared/browser-annotation";
import { browserMarkColor, drawingBounds, type BrowserStroke } from "./browser-annotation-marks";

export function renderMarkedPreview(
  image: HTMLImageElement, box: BrowserRegion | undefined, note: string, strokes: readonly BrowserStroke[] = [],
): string {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const fontSize = Math.max(14, Math.round(width / 54));
  const padding = fontSize;
  const lineHeight = Math.round(fontSize * 1.45);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create an image");

  const font = `${fontSize}px system-ui`;
  context.font = font;
  const lines: string[] = [];
  let line = "";
  for (const character of note.trim()) {
    if (character === "\n") {
      lines.push(line);
      line = "";
    } else if (context.measureText(line + character).width > width - padding * 2 && line) {
      lines.push(line);
      line = character;
    } else {
      line += character;
    }
  }
  if (line) lines.push(line);
  canvas.height = height + (lines.length ? padding * 2 + lines.length * lineHeight : 0);
  context.drawImage(image, 0, 0, width, height);
  drawMarks(context, width, height, box, strokes, Math.max(2, width / 300));
  if (lines.length) {
    context.fillStyle = "#18191d";
    context.fillRect(0, height, width, canvas.height - height);
    context.fillStyle = "#f2f4f8";
    context.font = font;
    context.textBaseline = "top";
    lines.forEach((text, index) => context.fillText(text, padding, height + padding + index * lineHeight));
  }
  return canvas.toDataURL("image/png");
}

function drawMarks(
  context: CanvasRenderingContext2D, width: number, height: number, box: BrowserRegion | undefined,
  strokes: readonly BrowserStroke[], lineWidth: number,
): void {
  context.lineWidth = lineWidth;
  context.strokeStyle = browserMarkColor;
  if (box) {
    context.strokeRect(box.x * width, box.y * height, box.width * width, box.height * height);
  }
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const [start, ...points] of strokes) {
    if (!start) continue;
    context.beginPath();
    context.moveTo(start.x * width, start.y * height);
    for (const point of points) context.lineTo(point.x * width, point.y * height);
    context.stroke();
  }
}

export function renderAnnotationThumbnail(image: HTMLImageElement, region: BrowserRegion, bounds: BrowserRegion | undefined,
  strokes: readonly BrowserStroke[]): string | undefined {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const drawing = drawingBounds(strokes);
  const x = Math.max(0, Math.min(region.x, drawing?.x ?? region.x) - .065);
  const y = Math.max(0, Math.min(region.y, drawing?.y ?? region.y) - .065);
  const right = Math.min(1, Math.max(region.x + region.width, drawing ? drawing.x + drawing.width : 0) + .065);
  const bottom = Math.min(1, Math.max(region.y + region.height, drawing ? drawing.y + drawing.height : 0) + .065);
  const cropWidth = (right - x) * width;
  const cropHeight = (bottom - y) * height;
  if (cropWidth <= 0 || cropHeight <= 0) return;
  const scale = Math.min(1, 320 / cropWidth, 168 / cropHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(cropWidth * scale));
  canvas.height = Math.max(1, Math.ceil(cropHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(scale, 0, 0, scale, -x * width * scale, -y * height * scale);
  context.drawImage(image, 0, 0, width, height);
  drawMarks(context, width, height, bounds, strokes, 1.5 / scale);
  return canvas.toDataURL("image/png");
}
