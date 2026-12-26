import { MenuItem } from "../MenuItem.js";
import { ICON_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../actionStyles.js";
import { Check, ChevronRight, List, Plus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { layoutRect, layoutViewport } from "../layoutGeometry.js";

export interface SectionActions {
  sections: string[];
  selected?: string | null;
  move(name: string | null): void;
  create(): void;
}

export function SectionMenu({ menu, close }: { menu: SectionActions; close(): void }) {
  const [open, setOpen] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const cancelLeave = () => window.clearTimeout(leaveTimer.current);
  useEffect(() => cancelLeave, []);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const anchor = layoutRect(trigger.current);
    const screen = layoutViewport();
    const box = layoutRect(panel.current);
    const left = anchor.right + box.width < screen.width - 8 ? anchor.right :
      Math.max(8, anchor.left - box.width);
    panel.current.style.left = left + "px";
    panel.current.style.top = Math.max(8, Math.min(anchor.top - 6, screen.height - box.height - 8)) + "px";
  }, [open, menu.sections.length]);
  return <div onMouseEnter={() => { cancelLeave(); setOpen(true); }} onMouseLeave={() => {
    // Allow a diagonal pointer path to the first or last submenu action.
    cancelLeave();
    leaveTimer.current = window.setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setOpen(false);
    }, 180);
  }} onKeyDown={event => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      cancelLeave();
      setOpen(true);
      requestAnimationFrame(() => panel.current?.querySelector("button")?.focus());
    } else if (open && (event.key === "ArrowLeft" || event.key === "Escape")) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <MenuItem ref={trigger} aria-haspopup="menu" aria-expanded={open}
      className="aria-expanded:bg-zinc-800/70" onClick={() => setOpen(true)}>
      <List size={16} />Move to section<ChevronRight size={14} className="ml-auto text-zinc-400" />
    </MenuItem>
    {open && <div ref={panel} role="menu" aria-label="Sections"
      className="fixed z-[140] max-h-[min(60dvh,26rem)] w-56 max-w-[calc(100vw-16px)] overflow-y-auto ui-surface-popover p-1.5">
      {menu.sections.map(name => <MenuItem key={name}
        onClick={() => { close(); menu.move(name); }}>
        <List size={16} className="shrink-0" /><span className="truncate">{name}</span>
        {menu.selected === name && <Check size={14} className="ml-auto shrink-0" />}
      </MenuItem>)}
      {menu.selected && <MenuItem onClick={() => { close(); menu.move(null); }}>
        <X size={16} />Remove from section</MenuItem>}
      {menu.sections.length > 0 && <div className="ui-muted-divider mx-2 my-1 border-t" />}
      <MenuItem onClick={() => { close(); menu.create(); }}>
        <Plus size={16} />New section…</MenuItem>
    </div>}
  </div>;
}

export function NewSectionDialog({ sections, close, move }: {
  sections: string[]; close(): void; move(name: string): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState("");
  const name = draft.trim();
  const duplicate = ["Pinned", "Projects", "Recents", "Archived", ...sections]
    .some(label => label.toLowerCase() === name.toLowerCase());
  const invalid = !name || duplicate || sections.length >= 64;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} aria-label="New section" onCancel={close}
    className="fixed inset-0 m-auto w-[26.25rem] max-w-[calc(100vw-2rem)] ui-surface-modal p-5">
    <form onSubmit={event => { event.preventDefault(); if (!invalid) { move(name); close(); } }}>
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">New section</h2>
        <button type="button" aria-label="Close" onClick={close} className={ICON_BUTTON}><X size={18} /></button>
      </div>
      <p className="mt-2 text-sm text-zinc-400">Group chats and projects however you like</p>
      <input aria-label="Section name" placeholder="Section name" maxLength={64} value={draft} required
        onChange={event => setDraft(event.currentTarget.value)}
        className="ui-input mt-4 h-11 w-full px-3 text-sm" />
      {(duplicate || sections.length >= 64) && <p role="alert" className="mt-2 text-sm text-amber-300">
        {duplicate ? "Choose a different section name." : "You can have up to 64 sections."}</p>}
      <div className="mt-4 flex justify-end gap-2 text-sm font-medium">
        <button type="button" className={SECONDARY_BUTTON} onClick={close}>Cancel</button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={invalid}>Create section</button>
      </div>
    </form>
  </dialog>, document.body);
}
