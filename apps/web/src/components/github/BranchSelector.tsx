import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { motion } from "framer-motion";
import { createPortal } from "react-dom";
import { Check, ChevronDown, GitBranch, Search } from "lucide-react";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss";
import { cn, composerWorkspaceChipClass, useViewportPopoverPosition } from "@legioncode/client-ui";

export interface BranchSelectorBranch {
  name: string;
  protected: boolean;
}

interface BranchSelectorProps {
  currentBranch: string;
  branches: BranchSelectorBranch[];
  isLoading?: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  onBranchSelect: (branch: string) => void;
  className?: string;
  placement?: "above" | "below";
}

export function BranchSelector({
  currentBranch,
  branches,
  isLoading = false,
  loadError = null,
  onRetry,
  onBranchSelect,
  className,
  placement = "below",
}: BranchSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const inside = useMemo(() => [panel], []);
  const close = useCallback(() => setIsOpen(false), []);
  useOutsideDismiss(trigger, isOpen, close, { additionalRefs: inside, escapeFocusRef: trigger });
  const style = useViewportPopoverPosition(isOpen, trigger, panel, {
    placement, align: "auto", preferredWidth: 280, minWidth: 220,
  });
  useEffect(() => {
    if (isOpen && style.visibility === "visible") {
      panel.current?.querySelector("input")?.focus({ preventScroll: true });
    }
  }, [isOpen, style.visibility]);

  return (
    <>
      <button
        type="button"
        ref={trigger}
        aria-label="Select branch"
        title={currentBranch}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={() => setIsOpen((current) => !current)}
        className={cn(composerWorkspaceChipClass, className, isOpen && "bg-white/5 text-zinc-100")}
      >
        <GitBranch size={14} className="shrink-0" />
        <span className="min-w-0 max-w-40 truncate">{currentBranch || "Choose branch"}</span>
        <ChevronDown size={13} className="shrink-0 text-zinc-500" />
      </button>
      {isOpen && createPortal(
        <BranchSelectorPanel
          panelRef={panel}
          style={{ ...style, overflowY: "auto" }}
          currentBranch={currentBranch}
          branches={branches}
          isLoading={isLoading}
          loadError={loadError}
          onRetry={onRetry}
          onBranchSelect={(branch) => {
            close();
            trigger.current?.focus({ preventScroll: true });
            onBranchSelect(branch);
          }}
        />,
        document.body,
      )}
    </>
  );
}

interface BranchSelectorPanelProps {
  currentBranch: string;
  branches: BranchSelectorBranch[];
  isLoading?: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  onBranchSelect: (branch: string) => void;
  className?: string;
  panelRef?: RefObject<HTMLDivElement | null>;
  style?: CSSProperties;
}

export function BranchSelectorPanel({
  currentBranch,
  branches,
  isLoading = false,
  loadError = null,
  onRetry,
  onBranchSelect,
  className,
  panelRef,
  style,
}: BranchSelectorPanelProps) {
  const [query, setQuery] = useState("");
  const visibleBranches = useMemo(
    () =>
      sortBranches(
        branches.filter((branch) =>
          branch.name.toLowerCase().includes(query.toLowerCase()),
        ),
        currentBranch,
      ),
    [branches, currentBranch, query],
  );
  return (
    <motion.div
      ref={panelRef}
      role="dialog"
      aria-label="Switch branch"
      initial={{ opacity: 0, y: -4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.98 }}
      className={cn(
        "ui-surface-popover absolute z-50 w-[min(20rem,calc(100vw-1rem))] overflow-hidden",
        className,
      )}
      style={style}
    >
      <div className="border-b border-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-500">
        Switch branch
      </div>
      <label className="relative block border-b border-zinc-800 p-2">
        <Search
          size={14}
          className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-500"
        />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a branch..."
          autoFocus
          className="ui-input w-full py-2 pl-8 pr-3 text-sm"
        />
      </label>
      <BranchSelectorList
        branches={visibleBranches}
        currentBranch={currentBranch}
        isLoading={isLoading}
        loadError={loadError}
        onRetry={onRetry}
        onSelect={onBranchSelect}
      />
      <div className="border-t border-zinc-800 bg-zinc-900/30 px-3 py-2 text-sm text-zinc-600">
        {branches.length} branches total
      </div>
    </motion.div>
  );
}

function BranchSelectorList({
  branches,
  currentBranch,
  isLoading,
  loadError,
  onRetry,
  onSelect,
}: {
  branches: BranchSelectorBranch[];
  currentBranch: string;
  isLoading: boolean;
  loadError: string | null;
  onRetry?: () => void;
  onSelect: (branch: string) => void;
}) {
  if (isLoading)
    return (
      <div className="px-4 py-6 text-center text-sm text-zinc-500">
        Loading branches...
      </div>
    );
  if (loadError)
    return (
      <div className="px-4 py-6 text-center text-sm text-zinc-400">
        <p>{loadError}</p>
        {onRetry ? (
          <button type="button" onClick={onRetry} className="mt-2 text-blue-400 hover:text-blue-300">
            Retry
          </button>
        ) : null}
      </div>
    );
  if (branches.length === 0)
    return (
      <div className="px-4 py-6 text-center text-sm text-zinc-500">
        No branches found
      </div>
    );
  return (
    <div className="max-h-56 overflow-y-auto py-1 no-scrollbar">
      {branches.map((branch) => (
        <button
          type="button"
          key={branch.name}
          onClick={() => onSelect(branch.name)}
          className={cn(
            "flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors hover:bg-zinc-800/70",
            branch.name === currentBranch && "bg-zinc-800/60 text-white",
          )}
        >
          <span className="w-4">
            {branch.name === currentBranch ? (
              <Check size={14} className="text-emerald-400" />
            ) : (
              <GitBranch size={14} className="text-zinc-600" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        </button>
      ))}
    </div>
  );
}

function sortBranches(
  branches: BranchSelectorBranch[],
  currentBranch: string,
): BranchSelectorBranch[] {
  return [...branches].sort((left, right) => {
    if (left.name === currentBranch) return -1;
    if (right.name === currentBranch) return 1;
    if (left.protected !== right.protected) return left.protected ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}
