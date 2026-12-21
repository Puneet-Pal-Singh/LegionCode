import { composerWorkspaceChipClass, useOutsideDismiss, useViewportPopoverPosition } from "@legioncode/client-ui";
import { ArrowRightLeft, ChevronUp, Cloud, Folder, LaptopMinimal } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function DesktopHandoffMenu({ machineName, onReview }: { machineName?: string; onReview: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const inside = useMemo(() => [panel], []);
  useOutsideDismiss(root, open, () => setOpen(false), { additionalRefs: inside, escapeFocusRef: trigger });
  const style = useViewportPopoverPosition(open, trigger, panel, { align: "auto", placement: "auto", preferredWidth: 268 });
  const Icon = machineName ? LaptopMinimal : Cloud;
  const Target = machineName ? Cloud : Folder;
  const label = machineName ?? "Cloud";
  return <div ref={root} className="inline-flex max-w-full items-center gap-1">
    <button type="button" className={composerWorkspaceChipClass} onClick={onReview}
      title={machineName ? "Continue in Cloud" : "Continue on this computer"}>
      <ArrowRightLeft size={15} aria-hidden="true" />Handoff
    </button>
    <button ref={trigger} type="button" className={composerWorkspaceChipClass} aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon size={15} /><span className="truncate">{label}</span><ChevronUp size={13} />
    </button>
    {open && createPortal(<div ref={panel} role="dialog" aria-label="Chat location"
      className="ui-surface-popover fixed z-50 overflow-y-auto p-1.5" style={style}>
      <div className="mb-1 truncate border-b border-white/10 px-2 py-2 text-sm">{label}</div>
      <button type="button" autoFocus className="ui-popover-item gap-2"
        onClick={() => { setOpen(false); onReview(); }}>
        <Target size={15} />{machineName ? "Move to Cloud" : "Move to linked folder"}
      </button>
    </div>, document.body)}
  </div>;
}
