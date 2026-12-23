import { MenuItem } from "../MenuItem.js";
import { Check, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

interface Props<T extends string> {
  label: string;
  heading: string;
  icon: LucideIcon;
  active?: boolean;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}

export function SidebarChoiceMenu<T extends string>({
  label, heading, icon: Icon, active, options, value, onChange,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const position = useViewportPopoverPosition(open, trigger, menu, {
    placement: "auto", gap: 4, preferredWidth: 176, minWidth: 160,
  });
  useOutsideDismiss(trigger, open, () => setOpen(false), { additionalRefs: [menu], escapeFocusRef: trigger });
  useLayoutEffect(() => {
    if (open && position.visibility === "visible") {
      menu.current?.querySelector<HTMLButtonElement>('button[aria-checked="true"]')?.focus({ preventScroll: true });
    }
  }, [open, position.visibility]);

  return <>
    <button type="button" ref={trigger} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen(!open)}
      className="grid size-9 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100">
      <Icon size={18} aria-hidden="true" className={active ? "text-emerald-300" : undefined} />
    </button>
    {open && createPortal(<div ref={menu} role="menu" aria-label={label} style={position}
      className="ui-surface-popover z-[130] overflow-y-auto p-1.5"
      onKeyDown={event => {
        if (event.key === "Tab") {
          setOpen(false);
          trigger.current?.focus();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll("button"));
        const current = items.findIndex(item => item === document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      <div className="px-2 py-1 text-sm text-zinc-500">{heading}</div>
      {options.map(option => <MenuItem key={option.value} role="menuitemradio"
        aria-checked={value === option.value} tabIndex={-1}
        onClick={() => { setOpen(false); trigger.current?.focus(); onChange(option.value); }}
        className="justify-between">
        {option.label}
        {value === option.value && <Check size={14} aria-hidden="true" />}
      </MenuItem>)}
    </div>, document.body)}
  </>;
}
