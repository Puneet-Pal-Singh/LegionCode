import { SectionMenu, type SectionActions } from "./SectionMenu.js";
import type { ThreadSidebarItem } from "@legioncode/sdk";
import { Archive, Check, Ellipsis, Folder, FolderOpen, MessageCircle, Pin, PinOff, Settings, SquarePen, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { layoutRect, layoutViewport } from "../layoutGeometry.js";

type ChatAction = (id: string) => void | Promise<void>;
export interface ProjectActions {
  name?: string;
  hint?: string;
  sections: SectionActions;
  chats: ThreadSidebarItem[];
  location?: string | null;
  pinned: boolean;
  onPinChange: (value: boolean) => void;
  onRename: ChatAction;
  onReadLocation?: () => Promise<string>;
  onReveal?: () => Promise<void>;
  onMarkRead?: ChatAction;
}
interface Props {
  label: string;
  project: ProjectActions;
  expanded: boolean;
  buttonRef?: (element: HTMLButtonElement | null) => void;
  onToggle: () => void;
  onCreate?: () => void;
  onArchive?: ChatAction;
  onRemove?: () => void | Promise<void>;
}
type View = "preview" | "menu" | "settings" | "remove" | "archive";
const iconButton = "grid size-7 shrink-0 place-items-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-zinc-100 focus-visible:bg-white/10";
const action = "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-white/[.08] focus-visible:bg-white/[.08] disabled:opacity-40";
const divider = "mx-2 my-1 border-t border-white/10";

export function ProjectRow({ label, project, expanded, buttonRef, onToggle, onCreate, onArchive, onRemove }: Props) {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const row = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const close = useCallback(() => { cancel(); setView(null); setError(""); }, []);
  const inside = useMemo(() => [panel], []);
  useOutsideDismiss(row, !!view, close, { additionalRefs: inside, escapeFocusRef: trigger });
  const preview = view === "preview";
  const [path, setPath] = useState("");
  const readLocation = useRef(project.onReadLocation);
  readLocation.current = project.onReadLocation;
  useEffect(() => {
    if (!preview || !readLocation.current) return;
    let current = true;
    void readLocation.current().then(value => { if (current) setPath(value); }, () => { if (current) setPath(""); });
    return () => { current = false; };
  }, [preview]);
  const position = useViewportPopoverPosition(!!view && !preview, trigger, panel, {
    align: "auto", placement: "auto", gap: 4, preferredWidth: 216, minWidth: 204,
  });
  useLayoutEffect(() => {
    if (!view || preview || position.visibility !== "visible") return;
    panel.current?.querySelector<HTMLElement>("input, button:enabled")?.focus({ preventScroll: true });
  }, [view, preview, position.visibility]);
  useLayoutEffect(() => {
    if (!preview || !row.current || !panel.current) return;
    const bounds = layoutRect(row.current);
    const screen = layoutViewport();
    const box = layoutRect(panel.current);
    panel.current.style.left = Math.max(8, Math.min(bounds.right + 4, screen.width - box.width - 8)) + "px";
    panel.current.style.top = Math.max(8, Math.min(bounds.top, screen.height - box.height - 8)) + "px";
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview, close, path]);
  const leave = () => {
    cancel();
    if (preview) timer.current = window.setTimeout(() => setView(current => current === "preview" ? null : current), 180);
  };
  const FolderIcon = expanded ? FolderOpen : Folder;
  const PinIcon = project.pinned ? PinOff : Pin;
  const pinLabel = project.pinned ? "Unpin project" : "Pin project";
  const unread = project.chats.filter(chat => chat.isUnread && !chat.isSelected);
  const active = project.chats.filter(chat => chat.displayStatus === "running" || chat.displayStatus === "waiting_for_approval" ||
    (chat.activityRun && !chat.activityRun.isTerminal && !chat.activityRun.outcome));
  const archivable = project.chats.filter(chat => !active.includes(chat) && !chat.isPinned);
  const pin = (value: boolean) => { close(); project.onPinChange(value); };
  const run = async (operation: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await operation(); close(); }
    catch { setError("Couldn’t complete this action. Check the project and try again."); }
    finally { setBusy(false); }
  };
  const reveal = project.onReveal;
  const option = (Icon: LucideIcon, title: string, select: () => void, disabled = false, key?: string) =>
    <button type="button" className={action} disabled={busy || disabled} onClick={select} data-key={key}>
      <Icon size={16} strokeWidth={1.65} aria-hidden="true" />{title}
      {key && <span className="ml-auto text-xs text-zinc-500">{key}</span>}
    </button>;
  return <div ref={row} data-sidebar-project="" data-sidebar-title={label} className={`group/project flex h-11 items-center rounded-xl pr-1 hover:bg-zinc-800/40 ${view ? "bg-zinc-800/40" : ""}`}
    onMouseLeave={leave} onMouseEnter={cancel}
    onKeyDown={event => {
      if (event.key === "Escape" && view) {
        event.preventDefault();
        close();
        trigger.current?.focus();
      }
    }}>
    <button type="button" ref={buttonRef} onClick={() => { close(); onToggle(); }}
      onMouseEnter={() => { cancel(); if (!view) timer.current = window.setTimeout(() => setView("preview"), 440); }}
      onMouseLeave={cancel}
      onKeyDown={event => { if (event.key === "ArrowRight") { event.preventDefault(); setView("preview"); } }}
      aria-describedby={preview ? id : undefined}
      className="grid h-full min-w-0 flex-1 grid-cols-[2.75rem_minmax(0,1fr)] items-center rounded-xl text-left text-zinc-300"
      aria-expanded={expanded} aria-label={`Toggle ${label}`}>
      <FolderIcon className="justify-self-center" size={18} strokeWidth={1.7} aria-hidden="true" />
      <span className="flex min-w-0 items-baseline gap-1.5 font-normal" title={project.hint ? label : undefined}>
        <span className="truncate text-[length:var(--lc-text-body)]">{project.name ?? label}</span>
        {project.hint && <span className="max-w-[45%] shrink-0 truncate text-[length:var(--lc-text-meta)] text-zinc-400">· {project.hint}</span>}
      </span>
    </button>
    <div className={`flex items-center gap-0.5 transition-opacity group-hover/project:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${view ? "" : "opacity-0"}`}>
      <button ref={trigger} type="button" aria-label={`Workspace actions for ${label}`} title="Project actions"
        aria-haspopup="dialog" aria-expanded={!!view && !preview} aria-describedby={view && !preview ? id : undefined}
        onClick={() => { cancel(); if (view && !preview) close(); else setView("menu"); }}
        className={iconButton + (view && !preview ? " bg-white/10" : "")}><Ellipsis size={16} /></button>
      {onCreate && <button type="button" className={iconButton} aria-label={`New task in ${label}`} title="New chat"
        onClick={() => { close(); onCreate(); }}><SquarePen size={15} strokeWidth={1.65} /></button>}
    </div>
    {view && createPortal(<div key={preview ? "preview" : "actions"} ref={panel} id={id} role="dialog" aria-label={label + (preview ? " details" : " project actions")}
      style={preview ? { position: "fixed", width: 350 } : position}
      className="z-[130] max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-white/10 bg-[rgb(var(--lc-composer-rgb))] p-1.5 text-[length:var(--lc-text-body)] text-zinc-100 shadow-xl shadow-black/30"
      onMouseEnter={cancel} onMouseLeave={leave}
      onKeyDown={event => {
        if (event.altKey || event.metaKey || event.ctrlKey || view !== "menu") return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        } else buttons.find(button => button.dataset.key === event.key.toUpperCase())?.click();
      }}>
      {preview ? <>
        <div className="flex items-center gap-2 px-2 py-1"><Folder size={16} /><strong className="min-w-0 flex-1 truncate font-medium">{label}</strong>
          <button className={iconButton} type="button" aria-label={pinLabel} title={pinLabel} onClick={() => pin(!project.pinned)}>
            <Pin size={15} fill={project.pinned ? "currentColor" : "none"} /></button></div>
        <div className="flex items-center gap-2 px-2 py-1.5"><MessageCircle size={15} className="text-zinc-400" />
          {project.chats.length} {project.chats.length === 1 ? "chat" : "chats"} · {unread.length} unread · {active.length} active</div>
        <div className={divider} />
        <div className="flex items-center gap-2 px-2 py-2 text-zinc-300"><Folder size={15} className="shrink-0" />
          <span className="break-all">{path || project.location || label}</span></div>
        <div className={divider} />
        {option(Settings, "Edit project", () => setView("settings"))}
      </> : view === "menu" ? <>
        {option(PinIcon, pinLabel, () => pin(!project.pinned), false, "P")}
        {option(Settings, project.onReveal ? "Local project settings" : "Project settings", () => setView("settings"), false, "E")}
        <div className={divider} />
        <SectionMenu menu={project.sections} close={close} />
        {reveal && option(FolderOpen, navigator.platform.startsWith("Mac") ? "Reveal in Finder" : "Show in folder", () => void run(reveal), false, "O")}
        <div className={divider} />
        {project.onMarkRead && option(Check, "Mark all as read", () => void run(async () => {
          for (const chat of unread) await project.onMarkRead?.(chat.selectionId);
        }), !unread.length)}
        {onArchive && option(Archive, "Archive chats", () => setView("archive"), !archivable.length, "A")}
        {onRemove && <><div className={divider} />{option(X, "Remove project", () => setView("remove"))}</>}
      </> : <form className="space-y-3 p-2" onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
        if (view === "settings" && name) { if (name === (project.name ?? label)) close(); else void run(() => project.onRename(name)); }
        if (view === "archive") void run(async () => {
          for (const chat of archivable) await onArchive?.(chat.selectionId);
        });
        if (view === "remove" && onRemove) void run(onRemove);
      }}>
        {view === "settings" ? <label className="block">Project name
          <input name="name" required maxLength={80} defaultValue={project.name ?? label} pattern=".*\S.*" className="mt-2 block w-full rounded-lg border border-white/15 bg-black/20 p-2" />
        </label> : view === "remove" ? <p>Remove {label} from Projects?</p> :
          <p>Archive {archivable.length} chats in {label}? Pinned and active chats stay here.</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} className="rounded-lg px-2 py-1 hover:bg-white/10" onClick={close}>Cancel</button>
          <button type="submit" disabled={busy} className="rounded-lg bg-white px-2 py-1 text-black">{view === "settings" ? "Save" : view === "archive" ? "Archive" : "Remove"}</button>
        </div>
      </form>}
      {error && <p role="alert" className="px-2 py-1 text-red-300">{error}</p>}
    </div>, document.body)}
  </div>;
}
