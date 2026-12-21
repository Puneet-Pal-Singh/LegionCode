import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Ellipsis, SquarePen } from "lucide-react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

type SectionActions = { onCreate?: () => void; starting: boolean };
const iconButton = "grid size-7 place-items-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-zinc-100 focus-visible:bg-white/10 disabled:opacity-40";

export function ThreadSidebarSectionHeader({ label, expanded, onToggle, sectionActions, children }: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
  sectionActions?: SectionActions;
  children?: ReactNode;
}): React.ReactElement {
  return (
    <div className="group/header flex h-11 items-center justify-between px-2">
      <button type="button" data-sidebar-handle="" data-sidebar-title={label} aria-keyshortcuts="Alt+Space" title="Drag to move, or press Option/Alt + Space" aria-label={`Toggle ${label}`} aria-expanded={expanded} onClick={onToggle} className="lc-thread-section-toggle group/section flex h-full select-none min-w-0 flex-1 items-center gap-1 text-left text-[length:var(--lc-text-body)] font-medium text-zinc-400 transition hover:text-zinc-300">
        <span className="truncate">{label}</span>
        <ChevronDown size={13} aria-hidden="true" className={`transition ${expanded ? "opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100" : "-rotate-90"}`} />
      </button>
      <div className="flex items-center gap-1">
        {sectionActions && <HeaderActions {...sectionActions} label={label} expanded={expanded} onToggle={onToggle} />}
        {children}
      </div>
    </div>
  );
}

function HeaderActions({ label, expanded, onToggle, onCreate, starting }: SectionActions & {
  label: string; expanded: boolean; onToggle(): void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const style = useViewportPopoverPosition(open, trigger, panel, {
    align: "auto", placement: "auto", preferredWidth: 208, minWidth: 192, gap: 4,
  });
  useOutsideDismiss(trigger, open, () => setOpen(false), { additionalRefs: [panel], escapeFocusRef: trigger });
  useEffect(() => {
    if (open && style.visibility === "visible") panel.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
  }, [open, style.visibility]);
  const ToggleIcon = expanded ? ChevronDown : ChevronRight;
  return <>
    <button ref={trigger} type="button" className={iconButton} aria-label={`More actions for ${label}`} title="Section actions"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis size={16} /></button>
    {onCreate && <button type="button" className={iconButton} aria-label={`New chat in ${label}`} title="New chat"
      disabled={starting} onClick={onCreate}><SquarePen size={15} strokeWidth={1.65} /></button>}
    {open && createPortal(<div ref={panel} role="dialog" aria-label={`${label} section actions`} style={style}
      className="ui-surface-popover fixed z-[100] overflow-y-auto p-1.5">
      {onCreate && <button type="button" className="ui-popover-item" disabled={starting}
        onClick={() => { setOpen(false); onCreate(); }}><SquarePen size={15} />New chat</button>}
      <button type="button" className="ui-popover-item"
        onClick={() => { setOpen(false); trigger.current?.focus(); onToggle(); }}>
        <ToggleIcon size={15} />{expanded ? "Collapse section" : "Expand section"}
      </button>
    </div>, document.body)}
  </>;
}
