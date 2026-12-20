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

const row = "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-white/[.08] focus-visible:bg-white/[.08]";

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
    <button ref={trigger} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open}
      className={row + (open ? " bg-white/[.08]" : "")} onClick={() => setOpen(true)}>
      <List size={16} />Move to section<ChevronRight size={14} className="ml-auto text-zinc-400" />
    </button>
    {open && <div ref={panel} role="menu" aria-label="Sections"
      className="fixed z-[140] max-h-[min(60dvh,26rem)] w-56 max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-white/10 bg-[rgb(var(--lc-composer-rgb))] p-1.5 text-[length:var(--lc-text-body)] text-zinc-100 shadow-xl shadow-black/30">
      {menu.sections.map(name => <button key={name} type="button" role="menuitem" className={row}
        onClick={() => { close(); menu.move(name); }}>
        <List size={16} className="shrink-0" /><span className="truncate">{name}</span>
        {menu.selected === name && <Check size={14} className="ml-auto shrink-0" />}
      </button>)}
      {menu.selected && <button type="button" role="menuitem" className={row} onClick={() => { close(); menu.move(null); }}>
        <X size={16} />Remove from section</button>}
      {menu.sections.length > 0 && <div className="mx-2 my-1 border-t border-white/10" />}
      <button type="button" role="menuitem" className={row} onClick={() => { close(); menu.create(); }}>
        <Plus size={16} />New section…</button>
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
    className="fixed inset-0 m-auto w-[26.25rem] max-w-[calc(100vw-2rem)] rounded-[1.5rem] border border-white/5 bg-[rgb(var(--lc-composer-rgb))] p-5 text-zinc-100 shadow-xl backdrop:bg-black/50">
    <form onSubmit={event => { event.preventDefault(); if (!invalid) { move(name); close(); } }}>
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">New section</h2>
        <button type="button" aria-label="Close" onClick={close} className="rounded-full p-1 text-zinc-300 hover:bg-white/10"><X size={18} /></button>
      </div>
      <p className="mt-2 text-sm text-zinc-400">Group chats and projects however you like</p>
      <input aria-label="Section name" placeholder="Section name" maxLength={64} value={draft} required
        onChange={event => setDraft(event.currentTarget.value)}
        className="mt-4 h-11 w-full rounded-xl border border-white/15 bg-transparent px-3 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500" />
      {(duplicate || sections.length >= 64) && <p role="alert" className="mt-2 text-sm text-amber-300">
        {duplicate ? "Choose a different section name." : "You can have up to 64 sections."}</p>}
      <div className="mt-4 flex justify-end gap-2 text-sm font-medium">
        <button type="button" className="rounded-xl border border-white/10 px-4 py-2 hover:bg-white/5" onClick={close}>Cancel</button>
        <button type="submit" className="rounded-xl bg-zinc-50 px-4 py-2 text-black disabled:opacity-60" disabled={invalid}>Create section</button>
      </div>
    </form>
  </dialog>, document.body);
}
