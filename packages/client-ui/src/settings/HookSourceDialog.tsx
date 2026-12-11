import { ChevronRight, X, type LucideIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

export function HookSourceDialog({ title, subtitle, summary, icon: Icon, children, onClose }: {
  title: string;
  subtitle: string;
  summary: string;
  icon: LucideIcon;
  children: ReactNode;
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="lc-hook-source" aria-haspopup="dialog"
      onClick={() => {
        setOpen(true);
        dialog.current?.showModal();
      }}>
      <Icon size={21} />
      <span><strong>{title}</strong><small>{summary}</small></span>
      <ChevronRight size={18} />
    </button>
    <dialog ref={dialog} className="lc-hook-dialog" aria-labelledby={heading}
      onClose={event => {
        if (event.currentTarget.open) return;
        setOpen(false);
        onClose?.();
      }} onClick={e => {
        if (e.target !== e.currentTarget) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
          dialog.current?.close();
      }}>
      <header>
        <h3 id={heading}><Icon size={21} />{title}</h3>
        <button type="button" aria-label={"Close " + title} onClick={() => dialog.current?.close()}><X size={17} /></button>
      </header>
      <p>{subtitle}</p>
      {open && <div className="lc-hook-body">{children}</div>}
    </dialog>
  </>;
}
