import { composerWorkspaceChipClass, useOutsideDismiss, useViewportPopoverPosition } from "@legioncode/client-ui";
import { ChevronDown, GitBranch, Search } from "lucide-react";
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
  const style = useViewportPopoverPosition(open, trigger, panel, { placement: "auto", align: "auto", preferredWidth: 320 });
  useOutsideDismiss(root, open, () => setOpen(false), { additionalRefs: inside, escapeFocusRef: trigger });
  return <div ref={root} className="ml-auto min-w-0 max-w-full">
    <button type="button" ref={trigger} className={composerWorkspaceChipClass}
      title={props.compare ? "Compare branches" : "Choose starting branch"} aria-expanded={open}
      aria-haspopup="dialog" onClick={() => setOpen(!open)}>
      <GitBranch size={15} /><span className="max-w-44 truncate">{props.branch}</span><ChevronDown size={13} />
    </button>
    {open && createPortal(<DesktopBranchPanel {...props} panelRef={panel} style={style}
      onClose={() => { setOpen(false); trigger.current?.focus(); }} />, document.body)}
  </div>;
}

export function DesktopBranchPanel({ branch, compare, load, onSelect, panelRef, style, onClose }: Options & {
  panelRef: RefObject<HTMLDivElement | null>; style: CSSProperties; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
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
  const refs = result && result !== "error" ? result.refs : [];
  const matches = refs.filter(ref => ref.toLowerCase().includes(query.trim().toLowerCase()));
  const rows = matches.includes(current) ? [current, ...matches.filter(ref => ref !== current)] : matches;
  const visible = rows.slice(0, 100);
  return <div ref={panelRef} role="dialog" aria-label={compare ? "Compare branches" : "Choose starting branch"}
    style={style} className="ui-surface-popover fixed z-50 flex w-80 flex-col overflow-y-auto p-2">
    <label className="mb-1 flex shrink-0 items-center gap-2 border-b border-white/10 px-2 py-2 text-zinc-400 focus-within:border-blue-400">
      <Search size={15} />
      <input type="search" autoFocus aria-label="Search refs" placeholder="Search refs…" value={query}
        onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 outline-none" />
    </label>
    {compare && <p className="px-2 py-1 text-xs text-zinc-400">Compare with the current checkout</p>}
    <div className="max-h-56 overflow-y-auto">
      {!result ? <p role="status">Loading refs…</p> : result === "error" ?
        <button type="button" className="ui-popover-item" onClick={() => retry(attempt + 1)}>Retry loading refs</button>
        : !visible.length ? <p role="status">No matching refs</p> : visible.map(ref => {
          const label = compare ? ref.replace(/^refs\/(heads|remotes)\//, "") : ref;
          return <button key={ref} type="button" className="ui-popover-item gap-2" title={ref}
            onClick={() => { onClose(); if (ref !== current) onSelect(ref); }}>
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
            {ref === current && <small className="text-zinc-400">current</small>}
          </button>;
        })}
    </div>
    {result && result !== "error" && (result.truncated || rows.length > visible.length) &&
      <p className="px-2 pt-2 text-xs text-zinc-400">Showing {visible.length} of {rows.length}{result.truncated ? "+" : ""} refs</p>}
  </div>;
}
