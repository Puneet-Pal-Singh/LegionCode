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
    const input = dialog.querySelector<HTMLElement>("[data-initial-focus]") ??
      dialog.querySelector<HTMLElement>("textarea, input:not([type=checkbox])");
    input?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    style={{ width }} className="fixed inset-0 m-auto max-h-[92dvh] max-w-[94vw] overflow-hidden rounded-[22px] border border-white/5 bg-[#292929] text-sm text-zinc-100 shadow-2xl backdrop:bg-black/30">
    <div className="flex max-h-[90dvh] flex-col gap-4 p-5 sm:p-6">
      <header className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-[1.32rem] leading-tight font-semibold tracking-tight">{title}</h2>
        <button type="button" aria-label={"Close " + title} onClick={close} className="rounded-lg p-1 hover:bg-white/10"><X size={18} /></button>
      </header>
      <div className="min-h-0 overflow-auto p-0.5">{children}</div>
      <footer className={"flex gap-3 " + (title.startsWith("Manage") ? "justify-between" : "justify-end")}>
        <button type="button" className="rounded-xl bg-white/5 px-5 py-2.5 hover:bg-white/10" onClick={close}>{save ? "Cancel" : "Done"}</button>
        {save && <button type="button" disabled={disabled} className="rounded-xl bg-zinc-50 px-5 py-2.5 font-medium text-zinc-900 hover:bg-white disabled:opacity-40" onClick={save}>{action}</button>}
      </footer>
    </div>
  </dialog>;
}
