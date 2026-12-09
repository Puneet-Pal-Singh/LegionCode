import { ChevronDown, FolderOpen } from "lucide-react";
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

export function DesktopFileOpenActions({ file }: { file: Omit<DesktopOpenWorkspaceFile, "target"> }) {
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
      setError(target === "vscode"
        ? "Could not open this file in VS Code. Check that VS Code is installed and the file is still available."
        : "Could not reveal this file in Finder.");
    } finally {
      setPending(false);
    }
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
