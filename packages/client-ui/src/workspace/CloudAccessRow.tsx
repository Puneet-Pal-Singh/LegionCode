import { useId } from "react";
import type { LucideIcon } from "lucide-react";
import { summaryActionClass, summaryIconClass, summaryRowClass } from "./SummaryRows.js";

export function CloudAccessRow({ icon: Icon, label, reason, open }: {
  icon: LucideIcon;
  label: string;
  reason?: string;
  open?: (button: HTMLButtonElement) => void;
}) {
  const id = useId();
  return <div>
    <button type="button" className={summaryRowClass + " " + summaryActionClass + " disabled:opacity-60"}
      disabled={!open || Boolean(reason)} aria-describedby={reason ? id : undefined} onClick={event => open?.(event.currentTarget)}>
      <Icon className={summaryIconClass} aria-hidden />{label}
    </button>
    {reason && <p id={id} className="pb-1 pl-9 pr-2 text-[length:var(--lc-text-meta)] text-zinc-400">{reason}</p>}
  </div>;
}
