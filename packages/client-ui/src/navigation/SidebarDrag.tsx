import { MessageCircle } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { layoutScale } from "../layoutGeometry.js";

export type SidebarSource = { kind: "section" | "chat"; id: string };
export type SidebarTarget = { section: string; chat?: string; project?: string; edge: "before" | "after" };
type Slot = SidebarTarget & { y: number; element: HTMLElement; description: string };
type Props = {
  nav: RefObject<HTMLElement | null>;
  enabled: boolean;
  allow: (source: SidebarSource, target: SidebarTarget) => boolean;
  move: (source: SidebarSource, target: SidebarTarget) => Promise<boolean>;
  onStart: (source: SidebarSource | null) => void;
};

const handles = "[data-sidebar-chat], [data-sidebar-handle]";
const sectionSelector = "[data-sidebar-section]";
const chatTargets = handles + ", [data-sidebar-project]";

// Escape can end a drag before the user releases the pointer. Suppress only
// that gesture's synthesized click, never the next deliberate click.
function suppressDragClick() {
  const block = new AbortController();
  const options = { capture: true, signal: block.signal };
  const clear = () => block.abort();
  window.addEventListener("click", event => {
    if (!event.detail) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
  }, options);
  window.addEventListener("pointerup", () => window.setTimeout(clear, 0), options);
  window.addEventListener("pointerdown", clear, options);
  window.addEventListener("pointercancel", clear, options);
  window.addEventListener("blur", clear, { signal: block.signal });
}

function sourceOf(button: HTMLElement): SidebarSource | undefined {
  if (button.dataset.sidebarChat) return { kind: "chat", id: button.dataset.sidebarChat };
  const id = button.closest<HTMLElement>(sectionSelector)?.dataset.sidebarSection;
  if (id) return { kind: "section", id };
}

// Read the visible rows again after scrolling, collapsing, or receiving a live
// update. Positions only guide the preview. A drop is always keyed by stable ID.
function destinations(nav: HTMLElement, source: SidebarSource, allow: Props["allow"]) {
  const slots: Slot[] = [];
  for (const element of nav.querySelectorAll<HTMLElement>(source.kind === "section" ? sectionSelector : chatTargets)) {
    if (element.closest("[inert]") || !element.getClientRects().length) continue;
    const section = element.closest<HTMLElement>(sectionSelector)?.dataset.sidebarSection;
    if (!section) continue;
    const chat = element.dataset.sidebarChat;
    const project = element.hasAttribute("data-sidebar-project")
      ? element.closest<HTMLElement>("[data-sidebar-owner]")?.dataset.sidebarOwner : undefined;
    const bounds = element.getBoundingClientRect();
    const label = element.dataset.sidebarTitle ?? element.querySelector<HTMLElement>("[data-sidebar-handle]")?.dataset.sidebarTitle;
    const add = (edge: Slot["edge"], y: number) => {
      const slot = { section, chat, project, edge, y, element, description: (source.kind === "chat" && !chat ? "In " : edge === "after" ? "After " : "Before ") + label };
      if (allow(source, slot)) slots.push(slot);
    };
    if (source.kind === "section" || chat) add("before", bounds.top);
    add("after", bounds.bottom);
  }
  return slots;
}

type Preview = { x: number; y: number; left: number; width: number; line?: number; title: string; chat: boolean };

export function SidebarDrag(props: Props) {
  const callbacks = useRef(props);
  callbacks.current = props;
  const [preview, setPreview] = useState<Preview>();
  const [announcement, setAnnouncement] = useState("");
  const { enabled, nav } = props;
  useEffect(() => {
    const region = nav.current;
    if (!enabled || !region) return;
    const listener = new AbortController();
    let stop: (() => void) | undefined;
    function begin(event: PointerEvent | KeyboardEvent) {
      if (!(event.target instanceof Element) || stop) return;
      const target = event.target.closest<HTMLElement>(handles);
      if (!target || !region?.contains(target)) return;
      const sourceId = sourceOf(target);
      if (!sourceId) return;
      const button = target;
      const source = sourceId;
      const pointer = event instanceof PointerEvent ? event : null;
      if (pointer && (pointer.button !== 0 || !pointer.isPrimary || pointer.ctrlKey)) return;
      if (event instanceof KeyboardEvent) {
        if (event.code !== "Space" || !event.altKey || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
      }
      const host = region;
      const item = source.kind === "section" ? button.closest<HTMLElement>(sectionSelector)! : button.closest("li") ?? button;
      const title = button.dataset.sidebarTitle ?? "";
      const initialOpacity = item.style.opacity;
      const drag = new AbortController();
      const options = { capture: true, signal: drag.signal };
      let active = false;
      let frame = 0;
      let slot: Slot | undefined;
      let x = pointer?.clientX ?? 0, y = pointer?.clientY ?? 0;
      function activate() {
        active = true;
        item.style.opacity = "0.35";
        host.dataset.sidebarDragging = "true";
        callbacks.current.onStart(source);
        if (pointer) {
          suppressDragClick();
          if (!button.hasPointerCapture(pointer.pointerId) && button.isConnected) button.setPointerCapture(pointer.pointerId);
        }
        setAnnouncement("Moving " + title + ". Use arrow keys, Enter to drop, or Escape to cancel.");
      }
      function finish(drop = false) {
        if (drag.signal.aborted) return;
        drag.abort();
        cancelAnimationFrame(frame);
        stop = undefined;
        if (!active) return;
        if (pointer && button.hasPointerCapture(pointer.pointerId)) button.releasePointerCapture(pointer.pointerId);
        item.style.opacity = initialOpacity;
        delete host.dataset.sidebarDragging;
        setPreview(undefined);
        callbacks.current.onStart(null);
        if (!drop || !slot || !item.isConnected || !slot.element.isConnected) {
          setAnnouncement("Move canceled.");
          return;
        }
        const target = slot;
        void callbacks.current.move(source, target).then(saved => {
          setAnnouncement(saved ? "Moved " + title + ". " + target.description : "Move canceled.");
          if (!pointer && host.isConnected) requestAnimationFrame(() => {
            const next = Array.from(host.querySelectorAll<HTMLElement>(handles)).find(element => {
              const value = sourceOf(element);
              return value?.kind === source.kind && value.id === source.id;
            });
            next?.focus();
          });
        });
      }
      stop = () => finish();
      function paint() {
        const bounds = host.getBoundingClientRect();
        const scale = layoutScale();
        const width = Math.max(0, bounds.width / scale - 24);
        const line = slot && slot.y >= bounds.top - 1 && slot.y <= bounds.bottom + 1 ? slot.y / scale : undefined;
        setPreview({ x: Math.max(0, Math.min(x / scale + 10, window.innerWidth / scale - width - 4)),
          y: Math.max(0, Math.min(y / scale + 12, window.innerHeight / scale - 40)),
          left: bounds.left / scale + 12, width, line, title, chat: source.kind === "chat" });
      }
      function track() {
        cancelAnimationFrame(frame);
        if (!item.isConnected) return finish();
        const bounds = host.getBoundingClientRect();
        slot = undefined;
        if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
          const speed = Math.max(0, 36 - (bounds.bottom - y)) - Math.max(0, 36 - (y - bounds.top));
          const previous = host.scrollTop;
          if (speed) host.scrollTop += speed / 3;
          if (previous !== host.scrollTop) frame = requestAnimationFrame(track);
          const hit = document.elementFromPoint(x, y)?.closest(source.kind === "section" ? sectionSelector : chatTargets);
          let distance = source.kind === "section" ? Infinity : 36 * layoutScale();
          for (const candidate of destinations(host, source, callbacks.current.allow)) {
            if (hit && candidate.element !== hit) continue;
            const gap = Math.abs(candidate.y - y);
            if (gap < distance) { distance = gap; slot = candidate; }
          }
        }
        paint();
      }
      function keydown(key: KeyboardEvent) {
        if (key.key === "Tab") return finish();
        if (pointer && key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        if (key.key === "Escape") return finish();
        if (key.key === "Enter" || key.code === "Space") return finish(true);
        if (key.key !== "ArrowUp" && key.key !== "ArrowDown") return;
        const slots = destinations(host, source, callbacks.current.allow);
        const down = key.key === "ArrowDown";
        const current = slots.find(candidate => candidate.element === slot?.element && candidate.edge === slot.edge);
        const start = current?.y ?? (down ? item.getBoundingClientRect().bottom : item.getBoundingClientRect().top);
        const next = (down ? slots : slots.reverse()).find(candidate => {
          if (!current && source.kind === "section" && candidate.edge === (down ? "before" : "after")) return false;
          return down ? candidate.y > start + 3 : candidate.y < start - 3;
        });
        if (!next) return;
        next.element.scrollIntoView({ block: "nearest" });
        const rect = next.element.getBoundingClientRect();
        slot = { ...next, y: next.edge === "before" ? rect.top : rect.bottom };
        x = rect.left; y = slot.y;
        setAnnouncement(next.description);
        paint();
      }
      window.addEventListener("keydown", keydown, options);
      window.addEventListener("blur", stop, { signal: drag.signal });
      document.addEventListener("visibilitychange", stop, options);
      if (!pointer) {
        activate();
        window.addEventListener("pointerdown", stop, options);
        return;
      }
      window.addEventListener("pointercancel", stop, options);
      button.addEventListener("lostpointercapture", stop, options);
      host.addEventListener("scroll", () => {
        if (active) { cancelAnimationFrame(frame); frame = requestAnimationFrame(track); }
      }, { signal: drag.signal });
      window.addEventListener("pointermove", move => {
        if (move.pointerId !== pointer.pointerId) return;
        x = move.clientX; y = move.clientY;
        if (!active) {
          if (!button.isConnected || !move.buttons) return finish();
          if (Math.hypot(x - pointer.clientX, y - pointer.clientY) < 5) return;
          activate();
        }
        move.preventDefault();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(track);
      }, options);
      window.addEventListener("pointerup", up => {
        if (up.pointerId !== pointer.pointerId) return;
        if (active) {
          x = up.clientX; y = up.clientY;
          track();
        }
        finish(true);
      }, options);
    }
    region.addEventListener("pointerdown", begin, { signal: listener.signal });
    region.addEventListener("keydown", begin, { capture: true, signal: listener.signal });
    return () => { stop?.(); listener.abort(); };
  }, [enabled, nav]);
  return <>
    <div className="sr-only" role="status">{announcement}</div>
    {enabled && preview && createPortal(<div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[150]">
      {preview.line !== undefined && <div className="absolute h-[2px] rounded-full bg-[#379bff]"
        style={{ left: preview.left, width: preview.width, top: preview.line - 1 }}>
        <span className="absolute -left-1 -top-[3px] size-2 rounded-full border-2 border-[#379bff] bg-zinc-950" />
      </div>}
      <div style={{ left: preview.x, top: preview.y, width: preview.width, height: 36 }}
        className="absolute flex items-center gap-2 rounded-xl border border-white/20 bg-[#262626] px-3 text-[length:var(--lc-text-body)] text-zinc-100 shadow-xl">
        {preview.chat && <MessageCircle size={16} className="shrink-0" />}<span className="truncate">{preview.title}</span>
      </div>
    </div>, document.body)}
  </>;
}
