import { Folders, Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { MenuItem } from "../MenuItem.js";
import { cn } from "../classnames.js";
import { FileChangesIcon } from "./FileChangesIcon.js";

interface WorkspaceAddMenuProps {
  onOpenFiles: () => void;
  onOpenChanges: () => void;
  align?: "left" | "right";
  triggerClassName?: string;
  triggerLabel?: string;
}

export function WorkspaceAddMenu({
  onOpenFiles,
  onOpenChanges,
  align = "left",
  triggerClassName,
  triggerLabel = "Files",
}: WorkspaceAddMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(rootRef, open, close);
  const runAndClose = (action: () => void) => () => {
    action();
    close();
  };

  return (
    <div ref={rootRef} className="group relative ml-1 shrink-0">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-white",
          triggerClassName,
        )}
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus size={17} />
      </button>
      <span className="pointer-events-none absolute left-1/2 top-full z-[90] mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 opacity-0 shadow-xl transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {triggerLabel}
      </span>
      {open ? (
        <div
          role="menu"
          className={cn(
            "ui-surface-popover absolute top-full z-[90] mt-1.5 w-44 p-1.5",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          <MenuItem onClick={runAndClose(onOpenFiles)}>
            <Folders size={16} />Files
          </MenuItem>
          <MenuItem onClick={runAndClose(onOpenChanges)}>
            <FileChangesIcon size={16} />File changes
          </MenuItem>
        </div>
      ) : null}
    </div>
  );
}
