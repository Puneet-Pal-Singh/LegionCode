import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { DANGER_BUTTON, ICON_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../actionStyles.js";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

export function EnvironmentDialog({ title, children, close, save, action = "Save", disabled, danger, width = 620, hideFooter, closeDisabled }: {
  title: string; children: ReactNode; close: () => void; save?: () => void;
  action?: string; danger?: boolean; disabled?: boolean; width?: number; hideFooter?: boolean; closeDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const input = dialog.querySelector<HTMLElement>("[data-initial-focus]") ??
      dialog.querySelector<HTMLElement>("textarea, input:not([type=checkbox])");
    input?.focus();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!closeDisabled) close(); }}
    onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    style={{ width }} className="fixed inset-0 m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden ui-surface-modal p-0">
    <div className="flex max-h-[90dvh] flex-col gap-4 p-5 sm:p-6">
      <header className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-lg leading-tight font-semibold tracking-tight">{title}</h2>
        <button type="button" disabled={closeDisabled} aria-label={"Close " + title} onClick={close} className={ICON_BUTTON}><X size={18} /></button>
      </header>
      <div className="min-h-0 overflow-auto p-0.5">{children}</div>
      {!hideFooter && <footer className="flex flex-wrap justify-end gap-2">
        <button type="button" className={SECONDARY_BUTTON} disabled={closeDisabled} onClick={close}>{save ? "Cancel" : "Done"}</button>
        {save && <button type="button" disabled={disabled} className={danger ? DANGER_BUTTON : PRIMARY_BUTTON} onClick={save}>{action}</button>}
      </footer>}
    </div>
  </dialog>, document.body);
}
