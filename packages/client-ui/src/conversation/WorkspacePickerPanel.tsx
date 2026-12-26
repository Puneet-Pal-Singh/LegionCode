import { Check, Folder, Search } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { cn } from "../classnames.js";

export const workspacePickerPosition = {
  align: "auto", placement: "below", preferredWidth: 280, minWidth: 252,
  gap: 5, keepTriggerVisible: true, minSpaceBelow: 180,
} as const;

export const pickerRow = "flex min-h-[var(--picker-row-height,30px)] w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[length:var(--lc-text-body)] leading-snug text-zinc-200 hover:bg-white/[0.07] aria-pressed:bg-white/[0.07] aria-pressed:text-white aria-checked:bg-white/[0.07] aria-checked:text-white focus-visible:bg-white/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";

export function WorkspacePickerSearch({ label, inputRef, value, onChange }: {
  label: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (query: string) => void;
}) {
  return (
    <label className="mx-2 mb-1.5 flex h-[var(--picker-search-height,2.25rem)] shrink-0 items-center gap-2 border-b border-white/10 text-zinc-400 focus-within:border-blue-500/80">
      <Search size={14} aria-hidden="true" className="shrink-0" />
      <input ref={inputRef} type="search" value={value} aria-label={label} placeholder={label + "…"}
        onChange={event => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-zinc-100 outline-none placeholder:text-zinc-400" />
    </label>
  );
}

type Item = { id: string; label: string; detail?: string };

interface WorkspacePickerProps {
  panelRef?: RefObject<HTMLDivElement | null>;
  id?: string;
  style?: CSSProperties;
  className?: string;
  title: string;
  searchLabel: string;
  kind: "projects" | "branches" | "refs";
  current?: string;
  items: readonly Item[];
  onSelect: (id: string) => void;
  hint?: string;
  empty?: string;
  status?: ReactNode;
  truncated?: boolean;
  children?: ReactNode;
}

export function WorkspacePickerPanel({
  panelRef, id, style, className, title, searchLabel, kind, current, items,
  onSelect, hint, empty, status, truncated, children,
}: WorkspacePickerProps) {
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (style?.visibility !== "hidden") search.current?.focus({ preventScroll: true });
  }, [style?.visibility]);

  const term = query.trim().toLowerCase();
  const matches = items.filter(item => !term || item.label.toLowerCase().includes(term)
    || item.detail?.toLowerCase().includes(term) || (kind === "refs" && item.id.toLowerCase().includes(term)));
  const selected = matches.findIndex(item => item.id === current);
  if (selected > 0) matches.unshift(...matches.splice(selected, 1));
  const projects = kind === "projects";
  const visible = projects ? matches : matches.slice(0, 100);

  return (
    <div ref={panelRef} id={id} role="dialog" aria-label={title} style={style}
      className={cn("ui-surface-popover fixed z-[80] flex w-80 flex-col overflow-y-auto rounded-xl p-1.5", className)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && event.target === search.current) {
          event.preventDefault();
          list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.click();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
          (buttons[next] ?? search.current)?.focus();
        }
      }}>
      <WorkspacePickerSearch label={searchLabel} inputRef={search} value={query}
        onChange={value => { setQuery(value); list.current?.scrollTo(0, 0); }} />
      {hint && <p className="px-2 py-1 text-xs text-zinc-400">{hint}</p>}
      <div ref={list} className="max-h-[calc(8*var(--picker-row-height,30px))] min-h-[var(--picker-row-height,32px)] overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {status || (!visible.length ? (
          <p role="status" className="px-2 py-2 text-xs text-zinc-400">{!items.length && empty ? empty : "No matching " + kind}</p>
        ) : visible.map(item => {
          const active = item.id === current;
          const characters = !projects && item.label.length > 28 ? Array.from(item.label) : null;
          const refName = projects ? undefined : item.id;
          return (
            <button key={item.id} type="button" className={pickerRow} aria-pressed={active}
              aria-label={refName}
              title={refName ?? (item.detail ? item.detail + " / " + item.label : item.label)}
              onClick={() => onSelect(item.id)}>
              {projects && <Folder size={15} aria-hidden className="shrink-0 text-zinc-400" />}
              <span className="flex min-w-0 flex-1">
                <span className="truncate">{characters ? characters.slice(0, -12).join("") : item.label}</span>
                {characters && <span className="max-w-[55%] shrink-0 truncate">{characters.slice(-12).join("")}</span>}
              </span>
              {item.detail && <span className="max-w-[42%] truncate text-xs text-zinc-400">{item.detail}</span>}
              {active && (projects ? <Check size={14} aria-label="Selected" className="shrink-0" />
                : <span className="text-xs text-zinc-400">current</span>)}
            </button>
          );
        }))}
      </div>
      {!status && (truncated || visible.length < matches.length) &&
        <p role="status" className="px-2 pb-1 pt-2 text-xs text-zinc-400">Showing {visible.length} of {matches.length}{truncated ? "+" : ""} {kind}</p>}
      {children && <div className="mt-1.5 shrink-0 border-t border-white/10 pt-1.5">{children}</div>}
    </div>
  );
}
