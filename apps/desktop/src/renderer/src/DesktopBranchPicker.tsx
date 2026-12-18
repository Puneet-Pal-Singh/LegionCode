import { WorkspacePickerPanel, workspacePickerPosition, composerWorkspaceChipClass, useOutsideDismiss, useViewportPopoverPosition } from "@legioncode/client-ui";
import { ChevronDown, GitBranch } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";

type Options = {
  branch: string;
  compare?: boolean;
  load: () => Promise<{ refs: readonly string[]; truncated?: boolean }>;
  onSelect: (ref: string) => void;
};

export function DesktopBranchPicker(props: Options) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const inside = useMemo(() => [panel], []);
  const style = useViewportPopoverPosition(open, trigger, panel, workspacePickerPosition);
  useOutsideDismiss(root, open, () => setOpen(false), { additionalRefs: inside, escapeFocusRef: trigger });
  return <div ref={root} className="ml-auto min-w-0 max-w-full">
    <button type="button" ref={trigger} className={composerWorkspaceChipClass + " aria-expanded:bg-white/10 aria-expanded:text-zinc-100"}
      title={props.compare ? "Compare branches" : "Choose starting branch"} aria-expanded={open}
      aria-haspopup="dialog" onClick={() => setOpen(!open)}>
      <GitBranch size={15} /><span className="max-w-44 truncate">{props.branch}</span><ChevronDown size={13} />
    </button>
    {open && createPortal(<DesktopBranchPanel {...props} className="lc-composer-picker" panelRef={panel} style={style}
      onClose={() => { setOpen(false); trigger.current?.focus(); }} />, document.body)}
  </div>;
}

export function DesktopBranchPanel({ branch, compare, load, onSelect, panelRef, style, className, onClose }: Options & {
  panelRef: RefObject<HTMLDivElement | null>; style: CSSProperties; className?: string; onClose: () => void;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<Options["load"]>> | "error">();
  const [attempt, retry] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let active = true;
    setResult(undefined);
    void loader.current().then(value => { if (active) setResult(value); },
      () => { if (active) setResult("error"); });
    return () => { active = false; };
  }, [attempt]);
  const current = compare ? "refs/heads/" + branch : branch;
  const items = useMemo(() => result && result !== "error" ? result.refs.map(id => ({
    id, label: compare ? id.replace(/^refs\/(heads|remotes)\//, "") : id,
  })) : [], [result, compare]);
  return (
    <WorkspacePickerPanel
      panelRef={panelRef} style={style} className={className} title={compare ? "Compare branches" : "Choose starting branch"}
      searchLabel="Search refs" kind="refs" current={current} items={items}
      truncated={result && result !== "error" && result.truncated}
      hint={compare ? "Compare with the current checkout" : undefined}
      onSelect={ref => { onClose(); if (ref !== current) onSelect(ref); }}
      status={!result ? (
        <p role="status" className="px-2 py-2 text-xs text-zinc-400">Loading refs…</p>
      ) : result === "error" ? (
        <button type="button" className="ui-popover-item" onClick={() => retry(attempt + 1)}>Retry loading refs</button>
      ) : null}
    />
  );
}
