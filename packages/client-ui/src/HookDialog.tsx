import { X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

/** Keep native focus and Escape handling when opened over Settings. */
export function HookDialog({ title, subtitle, icon: Icon, children, onClose }: {
  title: string;
  subtitle: string;
  icon: LucideIcon;
  children: ReactNode;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={heading}
      className="ui-surface-modal lc-hook-dialog m-auto w-[min(46rem,94vw)] overflow-hidden p-0 text-left backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      onClose={event => { if (!event.currentTarget.open) onClose(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) event.currentTarget.close();
      }}>
      <div className="flex max-h-[min(88dvh,52rem)] flex-col">
        <header className="ui-muted-divider flex shrink-0 items-center gap-3 border-b px-5 py-4">
          <Icon size={19} className="shrink-0 text-zinc-400" aria-hidden="true" />
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <h2 id={heading} className="text-xl font-semibold tracking-tight text-white">{title}</h2>
            <p className="mt-0.5 text-sm text-zinc-400">{subtitle}</p>
          </div>
          <button type="button" aria-label={"Close " + title} onClick={() => dialog.current?.close()}
            className="-mr-1 rounded-lg p-2 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white">
            <X size={16} />
          </button>
        </header>
        <div className="lc-hook-body min-h-0 overflow-y-auto overscroll-contain p-5">{children}</div>
      </div>
    </dialog>
  );
}
