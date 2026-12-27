import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function EnvironmentDialog({ title, children, close, save, action = "Save", disabled, width = 620 }: {
  title: string; children: ReactNode; close: () => void; save?: () => void;
  action?: string; disabled?: boolean; width?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("textarea, input:not([type=checkbox])")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    style={{ width }} className="lc-dialog-surface fixed inset-0 m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden text-sm">
    <div className="flex max-h-[90dvh] flex-col gap-4 p-5 sm:p-6">
      <header className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-xl font-semibold tracking-tight">{title}</h2>
        <button type="button" aria-label={"Close " + title} onClick={close} className="lc-dialog-icon p-1"><X size={18} /></button>
      </header>
      <div className="min-h-0 overflow-auto p-0.5">{children}</div>
      <footer className={"flex gap-3 " + (width > 900 && title.startsWith("Manage") ? "justify-between" : "justify-end")}>
        <button type="button" className="lc-dialog-button px-5 py-2.5" onClick={close}>{save ? "Cancel" : "Done"}</button>
        {save && <button type="button" disabled={disabled} className="lc-dialog-primary px-5 py-2.5 font-medium" onClick={save}>{action}</button>}
      </footer>
    </div>
  </dialog>;
}
