import { useOutsideDismiss } from "@legioncode/client-ui";
import {
  Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Ellipsis, Folders, FlaskConicalOff,
  GitBranch, Pilcrow, RefreshCw, Rows3, SquareSplitHorizontal, WrapText,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";

const sourceLabels = {
  "branch-changes": "Changes",
  "git-changes": "Uncommitted",
  "latest-turn": "Latest turn",
  "turn-diff": "Selected turn",
} as const;

export type DesktopReviewSource = keyof typeof sourceLabels;
export interface DesktopReviewScopeControls {
  value: DesktopReviewSource;
  onChange: (scope: DesktopReviewSource) => void;
  availableScopes: readonly DesktopReviewSource[];
}

type Layout = "stacked" | "split";

export function DesktopChangesToolbar({
  scope, base, counts, layout, onLayout, treeOpen, onToggleTree, onRefresh,
  wordWrap, onToggleWrap, collapsed, onToggleDiff, ignoreWhitespace, onToggleWhitespace,
  hideTests, onToggleTests,
}: {
  scope: DesktopReviewScopeControls;
  base?: string;
  counts: { additions: number; deletions: number } | null;
  layout: Layout;
  onLayout: (layout: Layout) => void;
  treeOpen: boolean;
  onToggleTree: () => void;
  onRefresh?: () => void;
  wordWrap: boolean;
  onToggleWrap: () => void;
  collapsed: boolean;
  onToggleDiff: () => void;
  ignoreWhitespace: boolean;
  onToggleWhitespace: () => void;
  hideTests: boolean;
  onToggleTests: () => void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(menu, open, close, { escapeFocusRef: trigger });

  return (
    <div className="desktop-changes-toolbar">
      <div className="desktop-changes-source">
        {scope.availableScopes.length > 1 ? (
          <label>
            <select aria-label="Changes source" value={scope.value}
              onChange={(event) => scope.onChange(event.target.value as DesktopReviewSource)}>
              {scope.availableScopes.map((key) => <option key={key} value={key}>{sourceLabels[key]}</option>)}
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </label>
        ) : <span>{sourceLabels[scope.value]}</span>}
        {base ? <span className="desktop-changes-base" title={`Compared with ${base}`}>vs {base}</span> : null}
        {counts ? <span className="desktop-changes-totals" aria-label={`${counts.additions} additions, ${counts.deletions} deletions`}>
          <span>+{counts.additions.toLocaleString()}</span><span>−{counts.deletions.toLocaleString()}</span>
        </span> : null}
      </div>
      <div className="desktop-changes-actions">
        <div className="desktop-changes-menu" ref={menu}>
          <button ref={trigger} type="button" className="desktop-sidebar-tab-action"
            aria-label="Diff view options" title="Diff view options" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Ellipsis size={16} />
          </button>
          {open ? (
            <div className="desktop-changes-options" role="group" aria-label="Diff view options">
              {onRefresh ? <button type="button" onClick={() => { onRefresh(); close(); trigger.current?.focus(); }}>
                <RefreshCw size={15} aria-hidden="true" /> Refresh
              </button> : null}
              <button type="button" aria-pressed={wordWrap} onClick={onToggleWrap}>
                <WrapText size={15} aria-hidden="true" /> Word wrap
                {wordWrap && <Check className="desktop-changes-option-check" size={14} aria-hidden="true" />}
              </button>
              <button type="button" onClick={onToggleDiff}>
                {collapsed ? <ChevronsUpDown size={15} aria-hidden="true" /> : <ChevronsDownUp size={15} aria-hidden="true" />}
                {collapsed ? "Expand diff" : "Collapse diff"}
              </button>
              <button type="button" aria-pressed={ignoreWhitespace} onClick={onToggleWhitespace}>
                <Pilcrow size={15} aria-hidden="true" /> Hide whitespace changes
                {ignoreWhitespace && <Check className="desktop-changes-option-check" size={14} aria-hidden="true" />}
              </button>
              <button type="button" aria-pressed={hideTests} onClick={onToggleTests}>
                <FlaskConicalOff size={15} aria-hidden="true" /> Hide test files
                {hideTests && <Check className="desktop-changes-option-check" size={14} aria-hidden="true" />}
              </button>
            </div>
          ) : null}
        </div>
        <div className="desktop-changes-layout" role="group" aria-label="Diff layout">
          <button type="button" className="desktop-sidebar-tab-action" aria-label="Unified diff" title="Unified diff"
            aria-pressed={layout === "stacked"} onClick={() => onLayout("stacked")}><Rows3 size={15} /></button>
          <button type="button" className="desktop-sidebar-tab-action" aria-label="Split diff" title="Split diff"
            aria-pressed={layout === "split"} onClick={() => onLayout("split")}><SquareSplitHorizontal size={15} /></button>
        </div>
        <button type="button" className="desktop-sidebar-tab-action desktop-changes-tree-toggle"
          aria-label="Changed files" title="Changed files" aria-pressed={treeOpen} onClick={onToggleTree}>
          <span className="desktop-changes-tree-icon" aria-hidden="true">
            <Folders size={17} />
            <GitBranch className="desktop-changes-tree-badge" size={11} strokeWidth={2.5} />
          </span>
        </button>
      </div>
    </div>
  );
}
