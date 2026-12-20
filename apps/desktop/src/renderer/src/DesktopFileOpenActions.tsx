import { ChevronDown, FolderOpen, Laptop } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOutsideDismiss, useViewportPopoverPosition } from "@legioncode/client-ui";
import { VSCodeIcon } from "@legioncode/client-ui/files";
import type { DesktopOpenWorkspaceFile } from "../../shared/desktop-api";

type FileOpenProps =
  | { file: Omit<DesktopOpenWorkspaceFile, "target">; computer?: string; preview?: never }
  | { preview: { path: string; content: string }; file?: never; computer?: never };

export function DesktopFileOpenActions({ file, computer, preview }: FileOpenProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const inside = useMemo(() => [panel], []);
  const focusLast = useRef(false);
  const close = useCallback(() => { setOpen(false); setError(null); }, []);
  const visible = !computer && (open || Boolean(error));
  const position = useViewportPopoverPosition(visible, trigger, panel, {
    placement: "auto", gap: 5, preferredWidth: error || preview ? 224 : 148,
  });
  useOutsideDismiss(menu, open || visible, close, { additionalRefs: inside, escapeFocusRef: trigger });
  useLayoutEffect(() => {
    if (!open || position.visibility !== "visible") return;
    panel.current?.querySelector<HTMLButtonElement>(focusLast.current ? "button:last-child" : "button:first-child")?.focus();
  }, [open, position.visibility]);

  async function openFile(target: DesktopOpenWorkspaceFile["target"]) {
    if (pending) return;
    setOpen(false);
    setError(null);
    setPending(true);
    try {
      if (preview) {
        const name = preview.path.split(/[\\/]/u).at(-1)?.slice(-255) || "preview";
        const result = await window.desktop.openFileCopy({ name, content: preview.content, target });
        if (result === "exists") setError("That file already exists. Choose a new name to save a copy.");
        if (result === "invalid-name") setError("Choose a local filename ending in .txt or .md.");
        if (result === "save-failed") setError("Could not save the copy. Choose a writable folder.");
        if (result === "open-failed") setError(target === "vscode"
          ? "Copy saved. Check that VS Code is installed to open it."
          : "Copy saved. Could not show it in Finder.");
        return;
      }
      await window.desktop.openWorkspaceFile({ ...file, target });
    } catch {
      if (preview) {
        setError("Could not export this preview. Only text up to 1 MiB can be saved.");
        return;
      }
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
      <div ref={menu} className="-mx-2 text-[length:var(--lc-text-body)] text-neutral-200"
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

  const primary = preview ? "Open a copy in VS Code" : "Open in VS Code";
  const choose = preview ? "Open a copy with" : "Open file with";
  return (
    <div className="desktop-file-open" ref={menu}>
      <div className="desktop-file-open-buttons" role="group" aria-label="Open file"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || pending) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            focusLast.current = event.key === "ArrowUp";
            setError(null);
            setOpen(true);
          } else if (event.altKey && event.key === "Enter" && !event.repeat) {
            event.preventDefault();
            void openFile("vscode");
          }
        }}>
        <button type="button" className="desktop-sidebar-tab-action" title={primary}
          style={{ width: 26, height: 24 }} aria-keyshortcuts="Alt+Enter"
          aria-label={primary} disabled={pending} onClick={() => void openFile("vscode")}>
          <VSCodeIcon />
        </button>
        <button ref={trigger} type="button" className="desktop-sidebar-tab-action" title={choose}
          aria-label={choose} aria-haspopup="menu" aria-expanded={open}
          style={{ width: 18, height: 24 }} aria-controls={open ? menuId : undefined}
          disabled={pending} onClick={() => { focusLast.current = false; setError(null); setOpen(!open); }}>
          <ChevronDown size={13} aria-hidden="true" />
        </button>
      </div>
      {visible && createPortal(
        <div ref={panel} id={menuId} role={open ? "menu" : "alert"} className="desktop-file-open-menu"
          aria-label={open ? choose : undefined} style={{ ...position, right: "auto" }}
          onKeyDown={event => {
            if (event.key === "Tab") {
              close();
              trigger.current?.focus();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const { firstElementChild: first, lastElementChild: last } = event.currentTarget;
            const item = event.key === "Home" ? first : event.key === "End" || event.target === first ? last : first;
            if (item instanceof HTMLButtonElement) item.focus();
          }}>
          {error ?? <>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => void openFile("vscode")}>
              <VSCodeIcon /> {preview ? primary : "VS Code"}
            </button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => void openFile("finder")}>
              <FolderOpen size={16} aria-hidden="true" /> {preview ? "Show a copy in Finder" : "Finder"}
            </button>
          </>}
        </div>, document.body)}
    </div>
  );
}
