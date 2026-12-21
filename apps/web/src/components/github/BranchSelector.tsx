import { useCallback, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, GitBranch } from "lucide-react";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss";
import { WorkspacePickerPanel, cn, composerWorkspaceChipClass, useViewportPopoverPosition } from "@legioncode/client-ui";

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
    placement, align: "auto", preferredWidth: 320, minWidth: 252, gap: 5, keepTriggerVisible: true, minSpaceBelow: 200,
  });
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
        className={cn(composerWorkspaceChipClass, className, isOpen && "bg-white/10 text-zinc-100")}
      >
        <GitBranch size={14} className="shrink-0" />
        <span className="min-w-0 max-w-40 truncate">{currentBranch || "Choose branch"}</span>
        <ChevronDown size={13} className="shrink-0 text-zinc-500" />
      </button>
      {isOpen && createPortal(
        <BranchSelectorPanel
          panelRef={panel}
          style={style}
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
  const items = useMemo(() => [...branches].sort((left, right) =>
    Number(right.protected) - Number(left.protected) || left.name.localeCompare(right.name),
  ).map(({ name }) => ({ id: name, label: name })), [branches]);

  return (
    <WorkspacePickerPanel
      panelRef={panelRef} style={style} className={className}
      title="Switch branch" searchLabel="Search branches" kind="branches"
      current={currentBranch} items={items} onSelect={onBranchSelect}
      status={isLoading ? (
        <p role="status" className="px-2 py-2 text-xs text-zinc-400">Loading branches…</p>
      ) : loadError ? (
        <div className="px-2 py-2 text-xs text-zinc-400">
          <p role="alert">{loadError}</p>
          {onRetry && <button type="button" onClick={onRetry} className="mt-2 text-blue-400 hover:text-blue-300">Retry</button>}
        </div>
      ) : null}
    />
  );
}
