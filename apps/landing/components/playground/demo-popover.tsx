import { useEffect, useId, useRef, useState, type ReactNode } from "react";

interface DemoPopoverProps {
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  position: string;
  children: (close: () => void) => ReactNode;
}

export default function DemoPopover({
  label,
  trigger,
  triggerClass,
  position,
  children,
}: DemoPopoverProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const triggerId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    document.getElementById(triggerId)?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    panel.current?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="min-w-0"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        id={triggerId}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={triggerClass}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={id}
          ref={panel}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          className={`absolute z-20 rounded-xl border border-white/10 bg-[#111113] p-1.5 text-left text-[13px] font-normal text-zinc-200 shadow-2xl outline-none [&_button]:rounded-md [&_button:hover]:bg-white/[.065] [&_button:focus-visible]:outline-1 [&_button:focus-visible]:outline-zinc-500 ${position}`}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}
