import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex min-h-[30px] items-center justify-between gap-2 px-2 text-[length:var(--lc-text-body)] font-normal text-zinc-400">
      {children}
    </h3>
  );
}

export function SummaryLoading({ label }: { label: string }) {
  return (
    <span role="status">
      {label}
    </span>
  );
}

export const summarySectionsClass =
  "[&>section:not(:first-child)]:mt-[14px]";
export const summaryRowClass =
  "flex min-h-[30px] w-full min-w-0 items-center gap-3 px-2 py-1 text-left text-[length:var(--lc-text-body)] text-zinc-200";
export const summaryIconClass =
  "grid size-[17px] shrink-0 place-items-center text-zinc-400 [&>svg]:size-[17px]";
export const summaryActionClass =
  "rounded-[6px] transition-colors hover:bg-white/[0.075] hover:text-white disabled:hover:bg-transparent disabled:hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";

// Keep child disclosures and scroll position while the group is collapsed.
export function SummarySection({ label, count, action, children }: {
  label: string; count: number; action?: ReactNode; children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const id = useId();
  return <section aria-label={label}>
    <SectionHeading>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="group/section -ml-1 flex min-h-[30px] flex-1 items-center gap-1 rounded-md px-1 text-left hover:text-zinc-200 focus-visible:outline-1">
        {label}
        {!open && <span className="text-zinc-400">· {count}</span>}
        <ChevronDown size={14} aria-hidden className={open
          ? "opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100 [@media(hover:none)]:opacity-100"
          : "-rotate-90"} />
      </button>
      {action}
    </SectionHeading>
    <div id={id} hidden={!open}>{children}</div>
  </section>;
}
