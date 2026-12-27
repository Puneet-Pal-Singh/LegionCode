import { layoutRect, layoutScale } from "../layoutGeometry.js";
import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

type PopoverPosition = Omit<CSSProperties, "maxHeight"> & { maxHeight?: number };

/** Use unscaled bounds for clipping checks, layout bounds for CSS positioning. */
export function getVisibleViewportBounds(scale = 1) {
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) / scale;
  const top = (viewport?.offsetTop ?? 0) / scale;
  const width = (viewport?.width ?? window.innerWidth) / scale;
  const height = (viewport?.height ?? window.innerHeight) / scale;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

/** One measured placement owner for fixed popovers, including portalled menus. */
export function useViewportPopoverPosition(
  isOpen: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  {
    align = "end",
    placement = "below",
    sideBoundaryRef,
    viewportPadding = 8,
    keepTriggerVisible = false,
    minSpaceBelow = Infinity,
    gap = 8,
    preferredWidth,
    minWidth = 0,
  }: {
    align?: "start" | "end" | "auto";
    placement?: "above" | "below" | "auto" | "left";
    /** Clear the enclosing menu horizontally while aligning with the trigger row. */
    sideBoundaryRef?: RefObject<HTMLElement | null>;
    viewportPadding?: number;
    keepTriggerVisible?: boolean;
    /** Prefer scrolling below the trigger when this much space remains. */
    minSpaceBelow?: number;
    gap?: number;
    preferredWidth?: number;
    minWidth?: number;
  } = {},
): PopoverPosition {
  const [position, setPosition] = useState<PopoverPosition>({
    position: "fixed",
    left: 0,
    top: 0,
    visibility: "hidden",
  });

  useLayoutEffect(() => {
    if (!isOpen) return;
    const visualViewport = window.visualViewport;
    const updatePosition = () => {
      if (!triggerRef.current || !panelRef.current) return;
      const trigger = layoutRect(triggerRef.current);
      const panel = layoutRect(panelRef.current);

      const {
        left: viewportLeft,
        top: viewportTop,
        width: viewportWidth,
        height: viewportHeight,
        right: viewportRight,
        bottom: viewportBottom,
      } = getVisibleViewportBounds(layoutScale());
      const availableWidth = Math.max(0, viewportWidth - viewportPadding * 2);
      const spaceRight = viewportRight - trigger.left - viewportPadding;
      const spaceLeft = trigger.right - viewportLeft - viewportPadding;
      const desiredWidth = preferredWidth ?? panel.width;
      const horizontal =
        align === "auto"
          ? spaceRight < desiredWidth && spaceLeft > spaceRight ? "end" : "start"
          : align;
      const width =
        preferredWidth === undefined
          ? Math.min(panel.width, availableWidth)
          : Math.min(
              availableWidth,
              Math.max(
                minWidth,
                Math.min(
                  preferredWidth,
                  Math.floor(horizontal === "start" ? spaceRight : spaceLeft),
                ),
              ),
            );
      const boundary = sideBoundaryRef?.current ? layoutRect(sideBoundaryRef.current) : trigger;
      const sideLeft = boundary.left - gap - width;
      const beside = placement === "left" && sideLeft >= viewportLeft + viewportPadding;
      const left = beside ? sideLeft : Math.max(
        viewportLeft + viewportPadding,
        Math.min(
          horizontal === "start" ? trigger.left : trigger.right - width,
          viewportRight - width - viewportPadding,
        ),
      );
      const viewportLimit = Math.max(0, viewportHeight - viewportPadding * 2);
      const measuredHeight = Math.min(panel.height, viewportLimit);
      const spaceBelow =
        viewportBottom - trigger.bottom - gap - viewportPadding;
      const spaceAbove = trigger.top - viewportTop - gap - viewportPadding;
      const above =
        placement === "above"
          ? measuredHeight <= spaceAbove || spaceAbove > spaceBelow
          : Math.min(measuredHeight, minSpaceBelow) > spaceBelow && spaceAbove > spaceBelow;
      const maxHeight = keepTriggerVisible && !beside
        ? Math.min(viewportLimit, Math.max(0, above ? spaceAbove : spaceBelow))
        : viewportLimit;
      const height = Math.min(measuredHeight, maxHeight);
      const desiredTop = beside ? trigger.top : above
        ? trigger.top - height - gap
        : trigger.bottom + gap;
      const top = Math.max(
        viewportTop + viewportPadding,
        Math.min(desiredTop, viewportBottom - height - viewportPadding),
      );
      setPosition((current) => {
        const nextWidth = preferredWidth === undefined ? undefined : width;
        if (
          current.left === left &&
          current.top === top &&
          current.maxHeight === maxHeight &&
          current.maxWidth === availableWidth &&
          current.width === nextWidth &&
          current.visibility === "visible"
        ) return current;
        return {
          position: "fixed",
          left,
          top,
          maxHeight,
          maxWidth: availableWidth,
          width: nextWidth,
          visibility: "visible",
        };
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    visualViewport?.addEventListener("resize", updatePosition);
    visualViewport?.addEventListener("scroll", updatePosition);
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updatePosition);
    if (panelRef.current) resizeObserver?.observe(panelRef.current);
    if (sideBoundaryRef?.current) resizeObserver?.observe(sideBoundaryRef.current);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      visualViewport?.removeEventListener("resize", updatePosition);
      visualViewport?.removeEventListener("scroll", updatePosition);
      resizeObserver?.disconnect();
    };
  }, [
    align,
    gap,
    isOpen,
    keepTriggerVisible,
    minWidth,
    minSpaceBelow,
    panelRef,
    placement,
    preferredWidth,
    sideBoundaryRef,
    triggerRef,
    viewportPadding,
  ]);

  return position;
}
