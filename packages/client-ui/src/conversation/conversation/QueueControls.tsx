import { CornerDownRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";

export function QueueIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d="M2.5 3v7a2 2 0 0 0 2 2H14m-2-2 2 2-2 2M6 3.5h7M6 7h4" />
    </svg>
  );
}

export const queueButton = "lc-queue-action inline-flex size-8 shrink-0 items-center justify-center rounded-lg";

export function QueueSteerButton({ disabled, onSteer }: { disabled: boolean; onSteer: () => void }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const position = useViewportPopoverPosition(open, trigger, tooltip, { placement: "above", gap: 3 });
  useEffect(() => {
    if (disabled) setOpen(false);
    if (!open || disabled) return;
    const hide = () => setOpen(false);
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    window.addEventListener("keydown", dismiss);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("scroll", hide, true);
    };
  }, [open, disabled]);
  return <>
    <button type="button" ref={trigger} disabled={disabled}
      className="lc-queue-action lc-queue-steer inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm"
      aria-label="Steer queued message" aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onClick={() => { setOpen(false); onSteer(); }}>
      <CornerDownRight size={16} aria-hidden="true" />
      <span>Steer</span>
    </button>
    {open && !disabled ? createPortal(
      <div id={id} role="tooltip" ref={tooltip} style={position}
        className="pointer-events-none fixed z-50 ui-surface-popover w-max rounded-lg px-3 py-1.5 text-xs leading-5">
        Submit without interrupting the model
      </div>, document.body,
    ) : null}
  </>;
}
