import type { BrowserRegion } from "../../shared/browser-annotation";

export function renderMarkedPreview(image: HTMLImageElement, box: BrowserRegion | undefined, note: string): string {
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
  if (box) {
    context.lineWidth = Math.max(2, width / 300);
    context.strokeStyle = "#568dff";
    context.strokeRect(box.x * width, box.y * height, box.width * width, box.height * height);
  }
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
