import { ChevronDown, FolderOpen, Laptop } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useOutsideDismiss } from "@legioncode/client-ui";
import type { DesktopOpenWorkspaceFile } from "../../shared/desktop-api";

function VSCodeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" className="desktop-vscode-icon" aria-hidden="true">
      <path d="M11.2 1 5.3 6.4 2.5 4.3 1 5.6 3.7 8 1 10.4l1.5 1.3 2.8-2.1 5.9 5.4 3.8-1.7V2.7L11.2 1zm0 4.1v5.8L7.2 8l4-2.9z" />
    </svg>
  );
}

export function DesktopFileOpenActions({ file, computer }: { file: Omit<DesktopOpenWorkspaceFile, "target">; computer?: string }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(menu, open, close, { escapeFocusRef: trigger });

  async function openFile(target: DesktopOpenWorkspaceFile["target"]) {
    if (pending) return;
    setOpen(false);
    setError(null);
    setPending(true);
    try {
      await window.desktop.openWorkspaceFile({ ...file, target });
    } catch {
      if (file.path === ".") {
        setError(target === "vscode" ? "Could not open project. Check that VS Code is installed." : "Could not open project in Finder.");
        return;
      }
      setError(target === "vscode"
        ? "Could not open this file in VS Code. Check that VS Code is installed and the file is still available."
        : "Could not reveal this file in Finder.");
    } finally {
      setPending(false);
    }
  }

  if (computer) {
    const action = "flex min-h-9 items-center gap-3 rounded-lg px-2 hover:bg-white/[0.07] disabled:opacity-50";
    return (
      <div ref={menu} className="-mx-2 text-[length:var(--lc-text-meta)] text-neutral-200"
        onKeyDown={event => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            trigger.current?.focus();
          }
        }}>
        <div className="flex items-center gap-3 pl-2 text-neutral-400">
          <Laptop size={16} className="w-5 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={computer}>{computer}</span>
          <button type="button" title="Open project in Finder" aria-label="Open project in Finder"
            className={action} disabled={pending} onClick={() => void openFile("finder")}><FolderOpen size={16} /></button>
        </div>
        <div className="flex rounded-lg hover:bg-white/[0.04]">
          <button type="button" className={action + " flex-1"} disabled={pending} onClick={() => void openFile("vscode")}>
            <span className="grid w-5 place-items-center"><VSCodeIcon /></span> Open in VS Code
          </button>
          <button type="button" ref={trigger} className={action} disabled={pending}
            aria-label="Open project with" aria-expanded={open} onClick={() => setOpen(!open)}>
            <ChevronDown size={16} />
          </button>
        </div>
        {open && <div role="group" aria-label="Open project with" className="mt-1 grid rounded-xl border border-white/10 p-1 shadow-lg">
          <button type="button" className={action} onClick={() => void openFile("vscode")}><VSCodeIcon /> VS Code</button>
          <button type="button" className={action} onClick={() => void openFile("finder")}><FolderOpen size={16} /> Finder</button>
        </div>}
        {error && <p className="px-2 py-1 text-red-400" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div className="desktop-file-open" ref={menu}>
      <div className="desktop-file-open-buttons">
        <button type="button" className="desktop-sidebar-tab-action" title="Open in VS Code"
          aria-label="Open in VS Code" disabled={pending} onClick={() => void openFile("vscode")}>
          <VSCodeIcon />
        </button>
        <button ref={trigger} type="button" className="desktop-sidebar-tab-action" title="Open file with"
          aria-label="Open file with" aria-haspopup="menu" aria-expanded={open}
          disabled={pending} onClick={() => { setError(null); setOpen((value) => !value); }}>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      {open ? (
        <div role="menu" className="desktop-file-open-menu" aria-label="Open file with">
          <button type="button" role="menuitem" onClick={() => void openFile("vscode")}><VSCodeIcon /> VS Code</button>
          <button type="button" role="menuitem" onClick={() => void openFile("finder")}><FolderOpen size={16} aria-hidden="true" /> Finder</button>
        </div>
      ) : null}
      {error ? <p className="desktop-file-open-menu" role="alert">{error}</p> : null}
    </div>
  );
}
