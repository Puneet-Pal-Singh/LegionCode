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

export const queueButton = "inline-flex size-[30px] shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400 disabled:opacity-50";

export function QueueSteerButton({ disabled, onSteer }: { disabled: boolean; onSteer: () => void }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const position = useViewportPopoverPosition(open, trigger, tooltip, { placement: "above", gap: 3 });
  useEffect(() => {
    if (!open) return;
    const hide = () => setOpen(false);
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    window.addEventListener("keydown", dismiss);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("scroll", hide, true);
    };
  }, [open]);
  return <>
    <button type="button" ref={trigger} disabled={disabled}
      className="inline-flex h-[30px] items-center gap-2 rounded-full px-2.5 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-zinc-400 disabled:opacity-50"
      aria-label="Steer queued message" aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onClick={() => { setOpen(false); onSteer(); }}>
      <CornerDownRight size={16} aria-hidden="true" />
      Steer
    </button>
    {open && !disabled ? createPortal(
      <div id={id} role="tooltip" ref={tooltip} style={position}
        className="pointer-events-none fixed z-50 w-max rounded-full border border-white/[0.07] bg-[#242424] px-[15px] py-[6px] text-[12px] leading-4 text-zinc-100 shadow-xl">
        Submit without interrupting the model
      </div>, document.body,
    ) : null}
  </>;
}
