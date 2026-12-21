import { SectionMenu, type SectionActions } from "./SectionMenu.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, ChevronDown, ChevronLeft, ChevronRight, Copy, Link, LockKeyhole, MoreHorizontal, Pencil, Pin, PinOff, Share, type LucideIcon } from "lucide-react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { useDevicePreferences } from "../settings/devicePreferences.js";

export interface ThreadActions {
  id: string;
  platform: "web" | "desktop";
  pinned: boolean;
  sections?: SectionActions;
  link?: string;
  unavailable?: string;
  rename?: (title: string) => Promise<void>;
  togglePin?: () => void | Promise<void>;
  archive?: () => void | Promise<void>;
}
type Page = "main" | "copy" | "rename" | "archive" | "unpin" | "share";
type MenuAction = { label: string; icon: LucideIcon; shortcut?: string; next?: Page; run?: () => void | Promise<void> };

export function ThreadActionsMenu({ title, actions, sidebar = false, share = false, onToggle }: {
  title: string;
  actions: ThreadActions;
  sidebar?: boolean;
  share?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const { id, platform, pinned, link, unavailable, rename, togglePin, archive } = actions;
  const { confirmArchive, confirmUnpin } = useDevicePreferences();
  const web = platform === "web";
  const [page, setPage] = useState<Page | null>(null);
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const additionalRefs = useMemo(() => [panel], []);
  const menuId = useId();
  const open = page !== null;
  const style = useViewportPopoverPosition(open, trigger, panel, {
    align: "auto", placement: "auto", preferredWidth: web ? 242 : 266, minWidth: 224, gap: 4,
  });
  const close = useCallback(() => {
    setPage(null);
    onToggle?.(false);
  }, [onToggle]);
  useOutsideDismiss(trigger, open, close, { additionalRefs, escapeFocusRef: trigger });
  useEffect(() => {
    if (!open || style.visibility !== "visible") return;
    const input = panel.current?.querySelector("input");
    if (input) input.select();
    else panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [open, page, style.visibility]);

  async function perform(command: () => void | Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await command();
      close();
      trigger.current?.focus({ preventScroll: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete the action.");
    } finally {
      setBusy(false);
    }
  }

  const entries: MenuAction[] = [];
  const pin: MenuAction = { label: pinned ? "Unpin" : "Pin", icon: pinned ? PinOff : Pin,
    shortcut: "P", next: pinned && confirmUnpin ? "unpin" : undefined, run: togglePin };
  if (page === "copy") {
    entries.push({ label: "Back", icon: ChevronLeft, next: "main" });
    if (link) entries.push({ label: "Copy link", icon: Link, run: () => navigator.clipboard.writeText(link) });
    entries.push({ label: "Copy title", icon: Copy, run: () => navigator.clipboard.writeText(title) },
      { label: "Copy chat ID", icon: Copy, run: () => navigator.clipboard.writeText(id) });
  } else if (page === "main") {
    if (sidebar && togglePin) entries.push(pin);
    if (rename) entries.push({ label: "Rename", icon: Pencil, shortcut: "R", next: "rename" });
    if (!sidebar && togglePin) entries.push(pin);
    if (link) entries.push({ label: "Share", icon: Share, next: "share" });
    entries.push(sidebar && link ? { label: "Copy link", icon: Copy, run: () => navigator.clipboard.writeText(link) }
      : { label: "Copy", icon: Copy, next: "copy" });
    if (archive) entries.push({ label: "Archive", icon: Archive, shortcut: "A", next: confirmArchive ? "archive" : undefined, run: archive });
  }
  const choose = (entry: MenuAction) => {
    setError("");
    if (entry.next) {
      if (entry.next === "rename") setDraft(title);
      setPage(entry.next);
    } else if (entry.run) void perform(entry.run);
  };
  const isMenu = page === "main" || page === "copy";
  const DialogIcon = page === "rename" ? Pencil : page === "share" ? LockKeyhole : page === "archive" ? Archive : PinOff;
  return <>
    <button type="button" ref={trigger} aria-label={share ? "Share private link" : sidebar ? "More actions for " + title : "Chat actions for " + title}
      aria-expanded={open} aria-controls={open ? menuId : undefined} aria-haspopup={share ? "dialog" : "menu"} title={share ? "Share private link" : title}
      onClick={() => {
        if (open) return close();
        setError("");
        setPage(share ? "share" : "main");
        onToggle?.(true);
      }}
      className={share ? "grid size-9 shrink-0 place-items-center rounded-full text-zinc-300 hover:bg-white/10 aria-expanded:bg-white/10" : sidebar ? "grid size-7 place-items-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-white" :
        "flex h-[33px] min-w-0 max-w-full items-center gap-2 px-[10px] text-zinc-100 hover:bg-white/10 aria-expanded:bg-white/10 " +
          (web ? "rounded-[8px] text-[1.12rem]" : "rounded-full text-[1rem]")}>
      {share ? <Share size={16} /> : sidebar ? <MoreHorizontal size={16} /> : <><span dir="auto" className="truncate">{title}</span><ChevronDown size={14} className="shrink-0" /></>}
    </button>
    {open && createPortal(
      <div id={menuId} ref={panel} role={isMenu ? "menu" : "dialog"} aria-label="Chat actions"
        className="ui-surface-popover fixed z-[100] overflow-y-auto p-[6px]"
        // Backdrop filters make the menu a containing block for its fixed submenu.
        style={actions.sections ? { ...style, backdropFilter: "none" } : style}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
          if (event.key === "Escape" || (event.key === "ArrowLeft" && page === "copy")) {
            event.stopPropagation();
            event.preventDefault();
            if (!share && page !== "main") { setPage("main"); setError(""); }
            else { close(); trigger.current?.focus(); }
            return;
          }
          if (!isMenu || busy) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
          } else if (event.key === "ArrowRight" && buttons[index]?.getAttribute("aria-haspopup") === "menu") {
            event.preventDefault();
            setPage("copy");
          } else {
            const shortcut = entries.find(entry => entry.shortcut === event.key.toUpperCase());
            if (!unavailable && shortcut) { event.preventDefault(); choose(shortcut); }
          }
        }}
        onBlur={event => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) close();
        }}>
        {entries.map(entry => (
          <div key={entry.label}>
            {entry.icon === Copy && page === "main" && actions.sections &&
              <SectionMenu menu={actions.sections} close={close} />}
            {entry.icon === Archive && web && <hr className="mx-2 my-1 border-zinc-800" />}
            <button type="button" role="menuitem" aria-haspopup={entry.next === "copy" ? "menu" : undefined}
              disabled={busy || Boolean(unavailable && entry.shortcut)} onClick={() => choose(entry)}
              className="ui-popover-item min-h-[32px]! gap-2 rounded-[6px]! px-2! py-1! focus-visible:bg-zinc-800/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-600 disabled:opacity-40">
              <entry.icon size={15} className="shrink-0 text-zinc-400" aria-hidden />
              <span className="flex-1">{entry.label}</span>
              {entry.shortcut && <kbd className="font-sans text-xs text-zinc-400">{entry.shortcut}</kbd>}
              {entry.next === "copy" && <ChevronRight size={14} className="text-zinc-400" aria-hidden />}
            </button>
          </div>
        ))}
        {!isMenu && <form className="space-y-2 p-[6px]" onSubmit={event => {
          event.preventDefault();
          if (page === "rename" && rename && draft.trim()) void perform(() => rename(draft.trim()));
          if (page === "archive" && archive) void perform(archive);
          if (page === "unpin" && togglePin) void perform(togglePin);
          if (page === "share" && link) void perform(() => navigator.clipboard.writeText(link));
        }}>
          <p className="flex items-center gap-2 font-medium">
            <DialogIcon size={15} className="shrink-0 text-zinc-400" aria-hidden />
            {page === "rename" ? "Rename chat" : page === "share" ? "Share private link" : page === "archive" ? "Archive this chat?" : "Unpin this chat?"}
          </p>
          {page === "rename" && <input aria-label="Chat title" className="ui-input h-[32px] w-full rounded-[6px] px-2" disabled={busy} value={draft} maxLength={80} onChange={event => setDraft(event.target.value)} />}
          {page === "share" && <p className="text-xs leading-snug text-zinc-400">Only someone already signed in to this account can open the link.</p>}
          <div className="flex justify-end gap-1.5 pt-0.5">
            <button type="button" className="min-h-[30px] rounded-[6px] px-2.5 text-zinc-300 hover:bg-zinc-800/70" onClick={() => { close(); trigger.current?.focus(); }}>Cancel</button>
            <button type="submit" className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[6px] bg-zinc-100 px-2.5 font-medium text-zinc-900 hover:bg-white disabled:opacity-40"
              disabled={busy || (page !== "share" && Boolean(unavailable)) || (page === "rename" && !draft.trim())}>
              {page === "share" && <Copy size={14} aria-hidden />}
              {page === "rename" ? "Save" : page === "share" ? "Copy link" : page === "archive" ? "Archive" : "Unpin"}
            </button>
          </div>
        </form>}
        {(error || unavailable) && <p className="px-2 py-1.5 text-xs leading-snug text-zinc-300 [overflow-wrap:anywhere]" role="alert">{error || unavailable}</p>}
      </div>, document.body)}
  </>;
}
