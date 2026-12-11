import { Grip, Link2, MousePointer2, SlidersHorizontal, Unlink2, X } from "lucide-react";
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type Ref } from "react";
import {
  browserStyleFields, type BrowserElement, type BrowserPoint, type BrowserRegion, type BrowserStyles,
} from "../../shared/browser-annotation";
import {
  addStrokePoint, browserMarkColor, browserStrokeLimit, drawingBounds, nearStroke, regionBetween,
  strokePoints, type BrowserStroke,
} from "./browser-annotation-marks";
import { renderAnnotationThumbnail, renderMarkedPreview } from "./browser-annotation-image";
import type { BrowserAnnotationDraft } from "./DesktopBrowserDraft";

type Selection = { region: BrowserRegion; element?: BrowserElement };
type StyleName = (typeof browserStyleFields)[number][0];
const annotationTools = ["Select", "Region", "Draw", "Erase"] as const;
type AnnotationTool = (typeof annotationTools)[number];
type Gesture = { pointerId: number; tool: AnnotationTool; start: BrowserPoint; stroke: BrowserStroke };

const percent = (number: number) => `${number * 100}%`;
const clamp = (number: number, maximum: number) => Math.max(0, Math.min(maximum, number));
function position(event: PointerEvent): BrowserPoint {
  const area = event.currentTarget.getBoundingClientRect();
  return { x: clamp((event.clientX - area.left) / area.width, 1), y: clamp((event.clientY - area.top) / area.height, 1) };
}

function StyleControls({ initial, changes, onChange }: {
  initial: BrowserStyles;
  changes: BrowserStyles;
  onChange: (changes: BrowserStyles) => void;
}) {
  const [linked, setLinked] = useState(false);
  const read = (name: StyleName) => changes[name] ?? initial[name] ?? "";
  const write = (name: StyleName, value: string) => {
    const next = { ...changes, [name]: value };
    if (linked && (name === "width" || name === "height") && /^\d+(\.\d+)?px$/.test(value)) {
      const other = name === "width" ? "height" : "width";
      const oldSize = parseFloat(read(name));
      const otherSize = parseFloat(read(other));
      if (oldSize > 0 && otherSize > 0) next[other] = `${Math.round(parseFloat(value) / oldSize * otherSize * 100) / 100}px`;
    }
    onChange(next);
  };
  return <div className="desktop-browser-style-tools" aria-label="Style controls">
    <p>Proposed styles</p>
    {browserStyleFields.map(([name, label]) => {
      const value = read(name);
      const swatch = name.endsWith("color") && CSS.supports("color", value);
      return <div className="desktop-browser-style-row" key={name}>
        <label>
          <span>{label}</span>
          <span className="desktop-browser-style-value">
            {swatch ? <i style={{ backgroundColor: value }} aria-hidden="true" /> : null}
            {name === "opacity" ? <input aria-label={label} type="range" min="0" max="1" step=".01"
              value={Number(value) || 0} onChange={(event) => write(name, event.target.value)} />
              : <input aria-label={label} value={value} maxLength={160} spellCheck={false}
                aria-invalid={Boolean(changes[name] && !CSS.supports(name, value))}
                onChange={(event) => write(name, event.target.value)} />}
          </span>
        </label>
        {name === "width" ? <button type="button" className="desktop-sidebar-tab-action"
          title="Link width and height" aria-label="Link width and height" aria-pressed={linked}
          onClick={() => setLinked(!linked)}>{linked ? <Link2 size={14} /> : <Unlink2 size={14} />}</button> : null}
      </div>;
    })}
  </div>;
}

export function DesktopBrowserAnnotation({ png, url, canAttach, onInspect, onCancel, onAttach, screenshotRef }: {
  png: string;
  url: string;
  canAttach: boolean;
  onInspect: (point: BrowserPoint) => Promise<BrowserElement | null>;
  onCancel: () => void;
  onAttach: (annotation: BrowserAnnotationDraft) => boolean;
  screenshotRef: Ref<() => string>;
}) {
  const area = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const floating = useRef<HTMLFormElement>(null);
  const noteInput = useRef<HTMLInputElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const move = useRef<{ pointer: BrowserPoint; offset: BrowserPoint } | null>(null);
  const pickRequest = useRef(0);
  const [tool, setTool] = useState<AnnotationTool>("Select");
  const [cursor, setCursor] = useState<BrowserPoint | null>(null);
  const [strokes, setStrokes] = useState<readonly BrowserStroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<BrowserStroke>([]);
  const drawnRegion = useMemo(() => drawingBounds(strokes), [strokes]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [rubberBand, setRubberBand] = useState<BrowserRegion | null>(null);
  const [note, setNote] = useState("");
  const [tools, setTools] = useState(false);
  const [styles, setStyles] = useState<BrowserStyles>({});
  const [offset, setOffset] = useState<BrowserPoint | null>(null);
  const [placement, setPlacement] = useState<BrowserPoint>({ x: 8, y: 8 });
  const [message, setMessage] = useState("");
  const box = rubberBand ?? selection?.region;
  const target = selection?.region ?? drawnRegion;
  const hasTarget = target !== null;

  useImperativeHandle(screenshotRef, () => () => {
    if (!image.current?.naturalWidth) throw new Error("Preview is unavailable");
    return renderMarkedPreview(image.current, selection?.region, note, strokes);
  }, [selection, note, strokes]);
  useEffect(() => () => { pickRequest.current += 1; }, []);
  useLayoutEffect(() => {
    if (!target || !area.current || !floating.current) return;
    const node = area.current;
    const panel = floating.current;
    const align = () => {
      const x = offset?.x ?? target.x * node.clientWidth;
      const y = offset?.y ?? (target.y + target.height) * node.clientHeight + 10;
      const availableX = Math.max(8, node.clientWidth - panel.offsetWidth - 8);
      const availableY = Math.max(8, node.clientHeight - panel.offsetHeight - 8);
      setPlacement({ x: Math.max(8, clamp(x, availableX)), y: Math.max(Math.min(48, availableY), clamp(y, availableY)) });
    };
    const observer = new ResizeObserver(align);
    observer.observe(node);
    observer.observe(panel);
    align();
    return () => observer.disconnect();
  }, [target, offset]);
  useEffect(() => { if (hasTarget) noteInput.current?.focus(); }, [hasTarget, selection]);

  const changeTool = (next: AnnotationTool) => {
    pickRequest.current += 1;
    setTool(next);
    setCursor(null);
    setMessage("");
  };

  const setTarget = (next: Selection) => {
    setOffset(null);
    setTools(false);
    setStyles({});
    setMessage("");
    setSelection(next);
  };

  const pick = async (point: BrowserPoint) => {
    const request = ++pickRequest.current;
    setCursor(null);
    const element = await onInspect(point).catch(() => null);
    if (request !== pickRequest.current) return;
    setTarget(element ? { element, region: element.region } : { region: regionBetween(point, point) });
  };

  const eraseAt = (point: BrowserPoint, element: HTMLElement) => {
    const { width, height } = element.getBoundingClientRect();
    setStrokes((current) => {
      const remaining = current.filter((stroke) => !nearStroke(stroke, point, width, height));
      return remaining.length === current.length ? current : remaining;
    });
  };

  const endGesture = (pointerId: number) => {
    if (gesture.current?.pointerId !== pointerId) return;
    gesture.current = null;
    setRubberBand(null);
    setActiveStroke([]);
  };

  const validChanges = Object.fromEntries(Object.entries(styles)
    .map(([name, value]): [string, string] => [name, value.trim()])
    .filter(([name, value]) => value && value !== selection?.element?.styles[name as StyleName]));
  const invalid = Object.entries(validChanges).some(([name, value]) => !CSS.supports(name, value));
  const canSubmit = canAttach && !invalid && Boolean(target && (note.trim() || Object.keys(validChanges).length || strokes.length));
  const selectionLabel = selection?.element?.selector.split(" > ").at(-1);

  return <div ref={area} className="desktop-browser-annotation" role="region" aria-label="Preview annotation"
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    }}>
    <div className="desktop-browser-annotation-image" data-tool={tool}
      onPointerDown={(event) => {
        if (event.button !== 0 || gesture.current) return;
        if (tool === "Draw" && strokes.length >= browserStrokeLimit) {
          setMessage("Erase a stroke before drawing another.");
          return;
        }
        pickRequest.current += 1;
        const point = position(event);
        gesture.current = { pointerId: event.pointerId, tool, start: point, stroke: [point] };
        event.currentTarget.setPointerCapture(event.pointerId);
        if (tool === "Erase") eraseAt(point, event.currentTarget);
      }}
      onPointerMove={(event) => {
        const point = position(event);
        if (tool === "Select") setCursor(point);
        const drawing = gesture.current;
        if (!drawing || drawing.pointerId !== event.pointerId) return;
        switch (drawing.tool) {
          case "Region": setRubberBand(regionBetween(drawing.start, point)); break;
          case "Draw":
            drawing.stroke = addStrokePoint(drawing.stroke, point);
            setActiveStroke(drawing.stroke);
            break;
          case "Erase": eraseAt(point, event.currentTarget); break;
        }
      }}
      onPointerUp={(event) => {
        const drawing = gesture.current;
        if (!drawing || drawing.pointerId !== event.pointerId) return;
        const point = position(event);
        endGesture(event.pointerId);
        switch (drawing.tool) {
          case "Select": void pick(point); break;
          case "Region": {
            const region = regionBetween(drawing.start, point);
            if (region.width > 0.009 && region.height > 0.009) setTarget({ region });
            break;
          }
          case "Draw": {
            const stroke = addStrokePoint(drawing.stroke, point);
            if (stroke.length > 1) setStrokes((current) => [...current, stroke]);
            break;
          }
        }
      }}
      onLostPointerCapture={(event) => endGesture(event.pointerId)}
      onPointerLeave={() => setCursor(null)}>
      <img ref={image} src={png} alt="Captured browser preview" draggable={false} />
      {box && box.width > 0 && box.height > 0 ? <span className="desktop-browser-annotation-region" style={{
        left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height),
      }}>
        {selectionLabel && !rubberBand ? <span className="desktop-browser-annotation-selection-label"
          title={selection?.element?.selector}>{selectionLabel}</span> : null}
      </span> : null}
      {strokes.length || activeStroke.length > 1 ? <svg className="desktop-browser-annotation-strokes"
        viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
        {[...strokes, activeStroke].filter((stroke) => stroke.length > 1).map((stroke, index) => <polyline key={index}
          points={strokePoints(stroke, 1000)} fill="none" stroke={browserMarkColor} strokeWidth="3" strokeLinecap="round"
          strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      </svg> : null}
      {cursor && tool === "Select" ? <MousePointer2 size={19} aria-hidden="true" className="desktop-browser-annotation-cursor"
        style={{ left: percent(cursor.x), top: percent(cursor.y) }} /> : null}
    </div>
    <div className="desktop-browser-annotation-tools" role="group" aria-label="Annotation tools">
      {annotationTools.map((item) => <button key={item} type="button" aria-pressed={tool === item}
        onClick={() => changeTool(item)}>{item}</button>)}
      <button type="button" className="desktop-sidebar-tab-action" aria-label="Close annotation" title="Close annotation"
        onClick={onCancel}><X size={14} /></button>
    </div>
    {target ? <form ref={floating} className="desktop-browser-annotation-float"
      aria-label="Annotate selection" style={{ left: placement.x, top: placement.y }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        const page = new URL(url);
        const preview = image.current?.naturalWidth
          ? renderAnnotationThumbnail(image.current, target, selection?.region, strokes) : undefined;
        if (!onAttach({ url: page.origin + page.pathname, selector: selection?.element?.selector,
          region: target, note, styles: validChanges, preview, ...(strokes.length ? { strokes } : {}) })) {
          setMessage("Remove an annotation from the draft before adding another.");
        }
      }}>
      <div className="desktop-browser-annotation-compose">
        <button type="button" className="desktop-sidebar-tab-action" title={selection?.element ? "Style controls" : "Select an element to inspect styles"}
          aria-label="Style controls" aria-expanded={tools} disabled={!selection?.element}
          onClick={() => setTools(!tools)}><SlidersHorizontal size={15} /></button>
        <input ref={noteInput} aria-label="Annotation note" placeholder="Describe the change…" value={note}
          maxLength={500} onChange={(event) => setNote(event.target.value)} />
        <button type="button" className="desktop-sidebar-tab-action desktop-browser-annotation-grip"
          aria-label="Move annotation panel" title="Drag to move, or use arrow keys"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            move.current = { pointer: { x: event.clientX, y: event.clientY }, offset: placement };
          }}
          onPointerMove={(event) => {
            if (!move.current) return;
            setOffset({ x: move.current.offset.x + event.clientX - move.current.pointer.x,
              y: move.current.offset.y + event.clientY - move.current.pointer.y });
          }}
          onLostPointerCapture={() => { move.current = null; }}
          onKeyDown={(event) => {
            const direction: Record<string, BrowserPoint> = {
              ArrowLeft: { x: -12, y: 0 }, ArrowRight: { x: 12, y: 0 },
              ArrowUp: { x: 0, y: -12 }, ArrowDown: { x: 0, y: 12 },
            };
            const delta = direction[event.key];
            if (!delta) return;
            event.preventDefault();
            setOffset({ x: placement.x + delta.x, y: placement.y + delta.y });
          }}><Grip size={16} /></button>
        <button type="submit" className="desktop-browser-attach" disabled={!canSubmit}>Attach</button>
      </div>
      {tools && selection?.element ? <StyleControls key={selection.element.selector}
        initial={selection.element.styles} changes={styles} onChange={setStyles} /> : null}
      {!canAttach || invalid || message ? <p className="desktop-browser-annotation-message" role="status">
        {!canAttach ? "Return to the original chat to attach this annotation."
          : invalid ? "Enter valid CSS values before attaching." : message}
      </p> : null}
    </form> : null}
  </div>;
}
