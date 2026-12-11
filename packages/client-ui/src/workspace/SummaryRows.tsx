import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex min-h-11 items-center justify-between gap-2 text-base font-normal text-neutral-400">
      {children}
    </h3>
  );
}

export function SummaryLoading({ label }: { label: string }) {
  return (
    <span role="status">
      <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export const summaryRowClass =
  "-mx-2 flex min-h-11 w-[calc(100%+1rem)] min-w-0 items-center gap-3 px-2 py-1.5 text-left text-base text-neutral-200";
export const summaryIconClass =
  "grid size-6 shrink-0 place-items-center text-neutral-400";
export const summaryActionClass =
  "rounded-lg transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";
