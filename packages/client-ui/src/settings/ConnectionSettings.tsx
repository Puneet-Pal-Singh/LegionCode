import { Search } from "lucide-react";
import type { ReactNode } from "react";

export const connectionAction =
  "lc-key-action inline-flex items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/[.04] px-3 py-1.5 font-medium hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50";

export function ConnectionGroup({ title, children, action }: {
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="lc-preference-group min-w-0" aria-label={title}>
      {title && <div className="lc-connection-heading mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[1.16rem] font-semibold tracking-tight">{title}</h3>
        {action}
      </div>}
      <div className="lc-preference-rows min-w-0 divide-y divide-white/10 rounded-xl border border-[var(--lc-color-border-subtle)] bg-[var(--lc-color-surface)]">
        {children}
      </div>
    </section>
  );
}

export function ConnectionTabs<T extends string>({ label, options, value, onChange, disabled }: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (tab: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="lc-segmented flex max-w-full flex-wrap items-center gap-1 self-start rounded-lg border border-[var(--lc-color-border-subtle)] bg-black/20 p-[3px]"
      role="group" aria-label={label}>
      {options.map(option => (
        <button key={option} type="button" disabled={disabled} aria-pressed={value === option}
          className="flex-1 rounded-md px-3 py-1.5 font-medium text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white disabled:opacity-60"
          onClick={() => onChange(option)}>{option}</button>
      ))}
    </div>
  );
}

export function ConnectionSearch({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="lc-catalog-search flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--lc-color-border-subtle)] bg-black/20 px-3 text-zinc-400 focus-within:border-[var(--lc-color-accent)]">
      <Search aria-hidden size={16} className="shrink-0" />
      <input type="search" className="min-w-0 flex-1 bg-transparent py-2 text-zinc-100 outline-none"
        value={value} aria-label={label} placeholder={label} onChange={event => onChange(event.target.value)} />
    </label>
  );
}
