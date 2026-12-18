import { layoutRect, layoutScale, layoutViewport } from "../layoutGeometry.js";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { getVisibleViewportBounds } from "../hooks/useViewportPopoverPosition.js";

interface SuggestionsProps {
  anchor: RefObject<HTMLElement | null>;
  id: string;
  label: string;
  activeId?: string;
  loading?: boolean;
  children: ReactNode;
}

/** Keep the list out of scrolling chat and welcome containers, with focus in the textarea. */
export function ComposerSuggestions({ anchor, id, label, activeId, loading, children }: SuggestionsProps) {
  const [position, setPosition] = useState<CSSProperties>();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const surface = anchor.current;
    if (!surface) return;
    const update = () => {
      const rect = layoutRect(surface);
      const viewport = getVisibleViewportBounds(layoutScale());
      const inset = Math.min(20, rect.width * 0.03);
      const left = Math.max(viewport.left + 8, rect.left + inset);
      const right = Math.min(viewport.right - 8, rect.right - inset);
      const above = rect.top - viewport.top - 8;
      const below = viewport.bottom - rect.bottom - 8;
      const flip = above < 100 && below > above;
      const room = flip ? below : above;
      setPosition({
        left, width: Math.max(0, right - left), maxHeight: Math.min(307, Math.max(0, room)),
        visibility: room < 32 || right <= left ? "hidden" : "visible",
        ...(flip ? { top: rect.bottom - 1 } : { bottom: layoutViewport().height - rect.top - 1 }),
      });
    };
    update();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    // Resizing a sidebar or a sibling notice can move the composer without resizing the window.
    for (let node: HTMLElement | null = surface; node; node = node.parentElement) resize?.observe(node);
    const scroll = (event: Event) => { if (event.target !== list.current) update(); };
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      resize?.disconnect();
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const panel = list.current;
    const item = activeId && document.getElementById(activeId);
    if (!panel || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < panel.scrollTop) panel.scrollTop = top;
    else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
  }, [activeId, position?.maxHeight]);

  return createPortal(
    <div ref={list} id={id} role="listbox" aria-label={label} aria-busy={loading}
      className="lc-composer-suggestions" data-below={position?.top !== undefined} style={position ?? { visibility: "hidden" }}
      onMouseDown={event => event.preventDefault()}>
      {children}
    </div>,
    document.body,
  );
}
