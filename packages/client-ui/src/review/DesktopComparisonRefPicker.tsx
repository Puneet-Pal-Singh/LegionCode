import { ArrowRight, Check, ChevronDown, Search } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import type { AppServerClient } from "@legioncode/sdk";

type RefList = Awaited<ReturnType<AppServerClient["listGitComparisonRefs"]>>;

export type DesktopComparisonControls = {
  branch?: string;
  base?: string;
  selectedRef?: string;
  onSelect: (ref?: string) => void;
  loadRefs: () => Promise<RefList>;
};

function describeRef(ref: string) {
  if (ref.startsWith("refs/heads/")) return { branch: ref.slice("refs/heads/".length), remote: null };
  const [remote, ...branch] = ref.slice("refs/remotes/".length).split("/");
  return { branch: branch.join("/"), remote };
}

export function DesktopComparisonRefPicker({ branch, base, selectedRef, onSelect, loadRefs }: DesktopComparisonControls) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [read, setRead] = useState<RefList | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(menu, open, close, { escapeFocusRef: trigger });

  async function load() {
    if (pending.current) return;
    pending.current = true;
    setFailed(false);
    try {
      setRead(await loadRefs());
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
    }
  }

  function toggle() {
    if (open) {
      close();
      return;
    }
    setQuery("");
    setOpen(true);
    void load();
  }

  function select(ref?: string) {
    close();
    if (ref === selectedRef) trigger.current?.focus();
    else onSelect(ref);
  }

  const search = query.trim().toLowerCase();
  const refs = read?.refs.filter((ref) => ref.toLowerCase().includes(search)) ?? [];
  const visibleRefs = refs.slice(0, 120);
  const showAutomatic = !search || "automatic".includes(search);
  const picked = selectedRef ? describeRef(selectedRef) : null;
  const label = base ?? (picked ? [picked.remote, picked.branch].filter(Boolean).join("/") : "Automatic");

  return (
    <div className="desktop-comparison" ref={menu}>
      {branch ? <span className="desktop-comparison-branch" title={branch}>{branch}</span> : null}
      {branch ? <ArrowRight className="desktop-comparison-arrow" size={13} aria-hidden="true" /> : null}
      <button ref={trigger} type="button" title={`Compare against ${label}`} aria-label="Comparison base"
        className="desktop-comparison-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
        <span>{label}</span><ChevronDown size={13} aria-hidden="true" />
      </button>
      {open ? (
        <div className="desktop-comparison-menu lc-dialog-popover" role="dialog" aria-label="Choose comparison base">
          <form className="lc-dialog-control" onSubmit={(event) => {
            event.preventDefault();
            if (query.trim() && refs.length > 0) select(refs[0]);
            else if (showAutomatic) select();
          }}>
            <Search size={15} aria-hidden="true" />
            <input aria-label="Search refs" type="search" placeholder="Search refs…" value={query}
              onChange={(event) => setQuery(event.target.value)} autoFocus />
          </form>
          <div className="desktop-comparison-columns" aria-hidden="true"><span>Branch</span><span>Location</span></div>
          <div className="desktop-comparison-results">
            {showAutomatic ? (
              <button type="button" aria-pressed={!selectedRef} onClick={() => select()}>
                {!selectedRef ? <Check size={14} aria-hidden="true" /> : null}
                <span>Automatic</span>
              </button>
            ) : null}
            {visibleRefs.map((ref) => {
              const { branch, remote } = describeRef(ref);
              return (
                <button key={ref} type="button" title={ref} aria-pressed={ref === selectedRef} onClick={() => select(ref)}>
                  {ref === selectedRef ? <Check size={14} aria-hidden="true" /> : null}
                  <span>{branch}</span><small>{remote ?? "Local"}</small>
                </button>
              );
            })}
            {failed ? <button type="button" onClick={() => void load()}><span>Retry loading refs</span></button>
              : !read ? <p role="status">Loading refs…</p>
                : !refs.length && !showAutomatic ? <p role="status">No matching refs.</p> : null}
            {refs.length > visibleRefs.length ? <p>Type to narrow the results.</p> : null}
            {read?.truncated ? <p>Some refs are outside the catalog limit.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
