import { ChevronRight, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HookDialog } from "../HookDialog.js";

export function HookSourceDialog({ title, subtitle, summary, icon: Icon, children, onClose }: {
  title: string;
  subtitle: string;
  summary: string;
  icon: LucideIcon;
  children: ReactNode;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="lc-hook-source" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon size={18} aria-hidden="true" />
      <span><strong>{title}</strong><small>{subtitle}</small></span>
      <span className="text-sm tabular-nums text-zinc-400">{summary}</span>
      <ChevronRight size={15} aria-hidden="true" />
    </button>
    {open && <HookDialog title={title} subtitle={subtitle} icon={Icon}
      onClose={() => { setOpen(false); onClose?.(); }}>
      {children}
    </HookDialog>}
  </>;
}
