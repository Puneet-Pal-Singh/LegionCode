import type { ReactNode } from "react";

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex min-h-9 items-center justify-between gap-2 text-[length:var(--lc-text-meta)] font-normal text-neutral-400">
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

export const summaryRowClass =
  "-mx-2 flex min-h-9 w-[calc(100%+1rem)] min-w-0 items-center gap-3 px-2 py-1.5 text-left text-[length:var(--lc-text-meta)] text-neutral-200";
export const summaryIconClass =
  "grid size-5 shrink-0 place-items-center text-neutral-400";
export const summaryActionClass =
  "rounded-lg transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";
