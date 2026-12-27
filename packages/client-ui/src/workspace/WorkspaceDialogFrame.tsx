import { useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { useModalFocus } from "../hooks/modal-focus.js";

/** Existing project-picker frame; hosts retain portal and background-inert ownership. */
export function WorkspaceDialogFrame({
  labelledBy,
  initialFocusRef,
  className = "",
  onClose,
  closeDisabled = false,
  closeLabel = "Close",
  children,
}: {
  labelledBy: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  onClose?: () => void;
  closeDisabled?: boolean;
  closeLabel?: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useModalFocus({
    isOpen: true,
    modalRef: dialogRef,
    initialFocusRef,
    onClose: () => { if (!closeDisabled) onClose?.(); },
  });

  return (
    <main
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      className={`lc-dialog-surface relative flex max-h-[calc(100dvh-3rem)] min-h-0 w-full max-w-2xl flex-col overflow-hidden ${className}`}
    >
      {onClose ? (
        <button type="button" onClick={onClose} disabled={closeDisabled} aria-label={closeLabel}
          className="lc-dialog-icon absolute right-4 top-4 z-10 p-2">
          <X size={17} />
        </button>
      ) : null}
      {children}
    </main>
  );
}
