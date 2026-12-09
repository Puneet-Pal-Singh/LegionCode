import { Crop, X } from "lucide-react";
import { useId, useRef, useState, type CSSProperties, type PointerEvent } from "react";

type Point = { x: number; y: number };
type Selection = { start: Point; end: Point };

const region = ({ start, end }: Selection) => ({
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
  width: Math.abs(start.x - end.x),
  height: Math.abs(start.y - end.y),
});

function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
  const area = event.currentTarget.getBoundingClientRect();
  const clamp = (coordinate: number) => Math.max(0, Math.min(1, coordinate));
  return {
    x: clamp((event.clientX - area.left) / area.width),
    y: clamp((event.clientY - area.top) / area.height),
  };
}

function annotate(image: HTMLImageElement, selection: Selection | null, note: string): string {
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
  if (selection) {
    const box = region(selection);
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

export function DesktopBrowserAnnotation({
  png, onCancel, onSave,
}: {
  png: string;
  onCancel: () => void;
  onSave: (png: string) => Promise<boolean>;
}) {
  const image = useRef<HTMLImageElement>(null);
  const noteId = useId();
  const pointer = useRef<{ id: number; start: Point } | null>(null);
  const [aspectRatio, setAspectRatio] = useState(1);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const box = selection && region(selection);
  const marked = Boolean(box && box.width > 0.008 && box.height > 0.008);

  const save = async () => {
    if (!image.current?.naturalWidth || saving) return;
    setSaving(true);
    setError(false);
    try {
      await onSave(annotate(image.current, marked ? selection : null, note));
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="desktop-browser-annotation" aria-label="Preview annotation"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.stopPropagation();
          onCancel();
        }
      }}>
      <div className="desktop-browser-annotation-heading">
        <Crop size={14} />
        <span>Annotate preview</span>
        <button type="button" className="desktop-sidebar-tab-action" aria-label="Close annotation"
          title="Close annotation" disabled={saving} onClick={onCancel}><X size={15} /></button>
      </div>
      <div className="desktop-browser-annotation-canvas">
        <div className="desktop-browser-annotation-image" style={{ "--preview-ratio": aspectRatio } as CSSProperties}
          onPointerDown={(event) => {
            if (event.button !== 0 || pointer.current) return;
            const start = pointerPosition(event);
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer.current = { id: event.pointerId, start };
            setSelection({ start, end: start });
          }}
          onPointerMove={(event) => {
            if (pointer.current?.id === event.pointerId) {
              setSelection({ start: pointer.current.start, end: pointerPosition(event) });
            }
          }}
          onPointerUp={(event) => {
            if (pointer.current?.id !== event.pointerId) return;
            setSelection({ start: pointer.current.start, end: pointerPosition(event) });
            pointer.current = null;
          }}
          onLostPointerCapture={() => { pointer.current = null; }}>
          <img ref={image} src={png} alt="Captured browser preview" draggable={false}
            onLoad={(event) => setAspectRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)} />
          {box ? <span className="desktop-browser-annotation-region" style={{
            left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%`,
          }} /> : null}
        </div>
      </div>
      <div className="desktop-browser-annotation-footer">
        <label htmlFor={noteId}>Drag to highlight a region, or add a note.</label>
        <textarea id={noteId} rows={2} placeholder="Add a note…"
          value={note} maxLength={240} onChange={(event) => setNote(event.target.value)} />
        <div className="desktop-browser-annotation-actions">
          {error ? <span role="alert">Couldn’t save the screenshot.</span> : null}
          <button type="button" disabled={!marked || saving} onClick={() => setSelection(null)}>Clear region</button>
          <button type="button" disabled={(!marked && !note.trim()) || saving}
            onClick={() => void save()}>Save annotated PNG</button>
        </div>
      </div>
    </section>
  );
}
