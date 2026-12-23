import { useThreadNavigation } from "./ThreadNavigation.js";
import { InlineThreadTitle } from "./InlineThreadTitle.js";
import { SectionMenu, type SectionActions } from "./SectionMenu.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, ExternalLink, Link, LockKeyhole, MoreHorizontal, Pencil, Pin, PinOff, Share, type LucideIcon } from "lucide-react";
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
  organizeUnavailable?: string;
  markRead?: () => void | Promise<void>;
  rename?: (title: string) => Promise<void>;
  togglePin?: () => void | Promise<void>;
  archive?: () => void | Promise<void>;
}
type Page = "main" | "copy" | "rename" | "archive" | "unpin" | "share";
type MenuAction = { label: string; icon: LucideIcon; shortcut?: string; next?: Page; run?: () => void | Promise<void> };

export function ThreadActionsMenu({ title, actions, sidebar = false, share = false, onStartRename, onToggle }: {
  title: string;
  actions: ThreadActions;
  sidebar?: boolean;
  share?: boolean;
  onStartRename?: () => void;
  onToggle?: (open: boolean) => void;
}) {
  const { id, pinned, link, unavailable, rename, togglePin, archive } = actions;
  const organizeUnavailable = sidebar ? actions.organizeUnavailable : unavailable;
  const blocked = (entry: MenuAction) => entry.shortcut === "R" ? unavailable : entry.shortcut === "P" || entry.shortcut === "A" ? organizeUnavailable : undefined;
  const { confirmArchive, confirmUnpin } = useDevicePreferences();
  const [page, setPage] = useState<Page | null>(null);
  const navigation = useThreadNavigation();
  const [headerSections, setHeaderSections] = useState<SectionActions>();
  const sections = actions.sections ?? headerSections;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const additionalRefs = useMemo(() => [panel], []);
  const menuId = useId();
  const open = page !== null;
  const style = useViewportPopoverPosition(open, trigger, panel, {
    align: "auto", placement: "auto", preferredWidth: 264, minWidth: 224, gap: 4,
  });
  const close = useCallback(() => {
    setPage(null);
    onToggle?.(false);
  }, [onToggle]);
  useOutsideDismiss(trigger, open, close, { additionalRefs, escapeFocusRef: trigger });
  useEffect(() => {
    if (!open || style.visibility !== "visible") return;
    panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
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
    if (togglePin) entries.push(pin);
    if (rename) entries.push({ label: "Rename", icon: Pencil, shortcut: "R", next: "rename" });
    if (link) entries.push({ label: "Share", icon: Share, next: "share" });
    entries.push({ label: "Copy", icon: Copy, next: "copy" });
    if (navigation) {
      const unread = navigation.unread.has(id) || Boolean(actions.markRead);
      entries.push({ label: unread ? "Mark as read" : "Mark as unread", icon: Eye, shortcut: "U", run: async () => {
        if (actions.markRead) await actions.markRead();
        navigation.setUnread(id, !unread);
      } });
    }
    if (link && actions.platform === "web") entries.push({ label: "Open in new window", icon: ExternalLink, shortcut: "W",
      run: () => { window.open(link, "_blank", "noopener,noreferrer,popup"); } });
    if (archive) entries.push({ label: "Archive", icon: Archive, shortcut: "A", next: confirmArchive ? "archive" : undefined, run: archive });
  }
  const choose = (entry: MenuAction) => {
    setError("");
    if (entry.next === "rename") {
      close();
      if (onStartRename) onStartRename();
      else setEditing(true);
    } else if (entry.next) {
      setPage(entry.next);
    } else if (entry.run) void perform(entry.run);
  };
  const isMenu = page === "main" || page === "copy";
  const DialogIcon = page === "share" ? LockKeyhole : page === "archive" ? Archive : PinOff;
  if (editing && rename) return <InlineThreadTitle title={title} save={rename} finish={restoreFocus => {
    setEditing(false);
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }} />;
  return <>
    <button type="button" ref={trigger} aria-label={share ? "Share private link" : sidebar ? "More actions for " + title : "Chat actions for " + title}
      aria-expanded={open} aria-controls={open ? menuId : undefined} aria-haspopup={share ? "dialog" : "menu"} title={share ? "Share private link" : title}
      onKeyDown={event => {
        if (event.key === "F2" && !share && rename && !unavailable) {
          event.preventDefault();
          choose({ label: "Rename", icon: Pencil, next: "rename" });
        }
      }}
      onClick={() => {
        if (open) return close();
        setError("");
        if (!sidebar && !share) setHeaderSections(navigation?.sections.current?.(id));
        setPage(share ? "share" : "main");
        onToggle?.(true);
      }}
      className={share ? "grid size-9 shrink-0 place-items-center rounded-full text-zinc-300 hover:bg-white/10 aria-expanded:bg-white/10" : sidebar ? "grid size-7 place-items-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-white" :
        "flex h-[33px] min-w-0 max-w-full items-center gap-2 px-[10px] text-zinc-100 hover:bg-white/10 aria-expanded:bg-white/10 rounded-full text-[1rem]"}>
      {share ? <Share size={16} /> : sidebar ? <MoreHorizontal size={16} /> : <><span dir="auto" className="truncate">{title}</span><ChevronDown size={14} className="shrink-0" /></>}
    </button>
    {open && createPortal(
      <div id={menuId} ref={panel} role={isMenu ? "menu" : "dialog"} aria-label="Chat actions"
        className="ui-surface-popover fixed z-[100] overflow-y-auto rounded-[18px]! bg-[#242424]! p-[6px]"
        // Backdrop filters make the menu a containing block for its fixed submenu.
        style={sections ? { ...style, backdropFilter: "none" } : style}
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
            if (shortcut && !blocked(shortcut)) { event.preventDefault(); choose(shortcut); }
          }
        }}
        onBlur={event => {
          if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) close();
        }}>
        {entries.map(entry => (
          <div key={entry.label}>
            {(entry.icon === Archive || entry.icon === Eye || entry.icon === ExternalLink) && <hr className="mx-2 my-1 border-white/10" />}
            <button type="button" role="menuitem" aria-haspopup={entry.next === "copy" ? "menu" : undefined}
              disabled={busy || Boolean(blocked(entry))} onClick={() => choose(entry)}
              className="ui-popover-item min-h-[32px]! gap-2.5 rounded-[10px]! px-3! py-1! focus-visible:bg-zinc-800/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-600 disabled:opacity-40">
              <entry.icon size={16} className="shrink-0" aria-hidden />
              <span className="flex-1">{entry.label}</span>
              {entry.shortcut && <kbd className="font-sans text-xs text-zinc-400">{entry.shortcut}</kbd>}
              {entry.next === "copy" && <ChevronRight size={14} className="text-zinc-400" aria-hidden />}
            </button>
            {entry.icon === Eye && sections && <>
              <SectionMenu menu={sections} close={close} />
            </>}
          </div>
        ))}
        {!isMenu && <form className="space-y-2 p-[6px]" onSubmit={event => {
          event.preventDefault();
          if (page === "archive" && archive) void perform(archive);
          if (page === "unpin" && togglePin) void perform(togglePin);
          if (page === "share" && link) void perform(() => navigator.clipboard.writeText(link));
        }}>
          <p className="flex items-center gap-2 font-medium">
            <DialogIcon size={16} className="shrink-0" aria-hidden />
            {page === "share" ? "Share private link" : page === "archive" ? "Archive this chat?" : "Unpin this chat?"}
          </p>
          {page === "share" && <p className="text-xs leading-snug text-zinc-400">Only someone already signed in to this account can open the link.</p>}
          <div className="flex justify-end gap-1.5 pt-0.5">
            <button type="button" className="min-h-[30px] rounded-[6px] px-2.5 text-zinc-300 hover:bg-zinc-800/70" onClick={() => { close(); trigger.current?.focus(); }}>Cancel</button>
            <button type="submit" className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[6px] bg-zinc-100 px-2.5 font-medium text-zinc-900 hover:bg-white disabled:opacity-40"
              disabled={busy || (page !== "share" && Boolean(organizeUnavailable))}>
              {page === "share" && <Copy size={14} aria-hidden />}
              {page === "share" ? "Copy link" : page === "archive" ? "Archive" : "Unpin"}
            </button>
          </div>
        </form>}
        {(error || unavailable || organizeUnavailable) && <p className="px-2 py-1.5 text-xs leading-snug text-zinc-300 [overflow-wrap:anywhere]" role="alert">{error || unavailable || organizeUnavailable}</p>}
      </div>, document.body)}
  </>;
}
