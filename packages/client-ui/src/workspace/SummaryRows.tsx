import type { ReactNode } from "react";

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex min-h-[26px] items-center justify-between gap-2 px-2.5 text-[length:var(--lc-text-meta)] font-medium text-zinc-400">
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
  "[&>section:not(:first-child)]:mt-1.5 [&>section:not(:first-child)]:border-t [&>section:not(:first-child)]:border-zinc-800 [&>section:not(:first-child)]:pt-1.5";
export const summaryRowClass =
  "flex min-h-[31px] w-full min-w-0 items-center gap-2.5 px-2.5 py-1 text-left text-[length:var(--lc-text-body)] text-zinc-200";
export const summaryIconClass =
  "grid size-[15px] shrink-0 place-items-center text-zinc-400 [&>svg]:size-[15px]";
export const summaryActionClass =
  "rounded-[6px] transition-colors hover:bg-zinc-800/70 hover:text-white disabled:hover:bg-transparent disabled:hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";
