import { DesktopComparisonRefPicker, type DesktopComparisonControls } from "./DesktopComparisonRefPicker.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import {
  Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Ellipsis, Folders, FlaskConicalOff,
  GitBranch, Pilcrow, RefreshCw, Rows3, Search, SquareSplitHorizontal, WrapText, type LucideIcon,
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
  repositories?: { names: readonly string[]; open: (index: number) => void };
  labels?: Partial<Record<DesktopReviewSource, string>>;
}

type Layout = "stacked" | "split";
type DiffAction = {
  label: string;
  Icon: LucideIcon;
  action: () => void;
  pressed?: boolean;
  disabled?: boolean;
};

export function DesktopChangesToolbar({
  scope, comparison, checkoutBranch, counts, layout, onLayout, treeOpen, onToggleTree, onRefresh,
  wordWrap, onToggleWrap, collapsed, hasVisibleFiles, onToggleDiff, ignoreWhitespace, onToggleWhitespace,
  hideTests, onToggleTests, onFind, findOpen,
}: {
  scope: DesktopReviewScopeControls;
  comparison?: DesktopComparisonControls;
  checkoutBranch?: string;
  counts: { additions: number; deletions: number; partial: boolean } | null;
  layout: Layout;
  onLayout: (layout: Layout) => void;
  treeOpen: boolean;
  onToggleTree: () => void;
  onRefresh?: () => void;
  wordWrap: boolean;
  onToggleWrap: () => void;
  collapsed: boolean;
  hasVisibleFiles: boolean;
  onToggleDiff: () => void;
  ignoreWhitespace: boolean;
  onToggleWhitespace: () => void;
  hideTests: boolean;
  onToggleTests: () => void;
  onFind: () => void;
  findOpen: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideDismiss(menu, open, close, { escapeFocusRef: trigger });

  const refresh: DiffAction | null = onRefresh ? { label: "Refresh changes", Icon: RefreshCw, action: onRefresh } : null;
  const expand: DiffAction = {
    label: collapsed ? "Expand diff" : "Collapse diff",
    Icon: collapsed ? ChevronsUpDown : ChevronsDownUp,
    action: onToggleDiff,
    disabled: !hasVisibleFiles,
  };
  const find: DiffAction = { label: "Find in diff", Icon: Search, action: onFind, pressed: findOpen, disabled: !hasVisibleFiles };
  const toggles: DiffAction[] = [
    find,
    { label: "Word wrap", Icon: WrapText, pressed: wordWrap, action: onToggleWrap },
    { label: "Hide whitespace changes", Icon: Pilcrow, pressed: ignoreWhitespace, action: onToggleWhitespace },
    { label: "Hide test files", Icon: FlaskConicalOff, pressed: hideTests, action: onToggleTests },
  ];
  const quickActions = (items: (DiffAction | null)[]) =>
    items.map((item) => item && (
      <button key={item.label} type="button" className="desktop-sidebar-tab-action"
        aria-label={item.label} title={item.label} onClick={item.action}
        aria-pressed={item.pressed}
        disabled={item.disabled}>
        <item.Icon size={15} aria-hidden="true" />
      </button>
    ));

  return (
    <div className="desktop-changes-toolbar">
      <div className="desktop-changes-source">
        {scope.availableScopes.length > 1 || scope.repositories ? (
          <label>
            <select aria-label="Changes source" value={scope.value}
              onChange={(event) => {
                const value = event.target.value;
                const source = scope.availableScopes.find(key => key === value);
                if (source) scope.onChange(source);
                else scope.repositories?.open(Number(value));
              }}>
              {scope.availableScopes.map((key) => <option key={key} value={key}>{scope.labels?.[key] ?? sourceLabels[key]}</option>)}
              {scope.repositories && <optgroup label="Cloud repositories">
                {scope.repositories.names.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </optgroup>}
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </label>
        ) : <span>{scope.labels?.[scope.value] ?? sourceLabels[scope.value]}</span>}
        {comparison ? <DesktopComparisonRefPicker {...comparison} /> : null}
        {checkoutBranch ? (
          <span className="desktop-comparison-branch" title={`Working tree on ${checkoutBranch}`}>
            {checkoutBranch}
          </span>
        ) : null}
      </div>
      <div className="desktop-changes-actions">
        {counts ? <span className="desktop-changes-totals"
          title={counts.partial ? "Line totals for files with available counts" : undefined}
          aria-label={`${counts.additions} additions, ${counts.deletions} deletions${counts.partial ? ", files with available counts only" : ""}`}>
          <span>+{counts.additions.toLocaleString()}</span><span>−{counts.deletions.toLocaleString()}</span>
        </span> : null}
        <div className="desktop-changes-inline">{quickActions([refresh, expand])}</div>
        <div className="desktop-changes-menu" ref={menu}>
          <button ref={trigger} type="button" className="desktop-sidebar-tab-action"
            aria-label="Diff view options" title="Diff view options" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Ellipsis size={16} />
          </button>
          {open ? (
            <div className="desktop-changes-options" role="group" aria-label="Diff view options">
              {[refresh, expand, ...toggles].map((item) => item && (
                <button key={item.label} type="button" onClick={() => {
                  item.action();
                  if (item === find || item === refresh) close();
                  if (item === refresh) trigger.current?.focus();
                }} aria-pressed={item.pressed} disabled={item.disabled}>
                  <item.Icon size={15} aria-hidden="true" /> {item.label}
                  {item.pressed ? <Check className="desktop-changes-option-check" size={14} aria-hidden="true" /> : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="desktop-changes-layout" role="group" aria-label="Diff layout">
          <button type="button" className="desktop-sidebar-tab-action" aria-label="Unified diff" title="Unified diff"
            aria-pressed={layout === "stacked"} onClick={() => onLayout("stacked")}><Rows3 size={15} /></button>
          <button type="button" className="desktop-sidebar-tab-action" aria-label="Split diff" title="Split diff"
            aria-pressed={layout === "split"} onClick={() => onLayout("split")}><SquareSplitHorizontal size={15} /></button>
        </div>
        <div className="desktop-changes-inline">{quickActions(toggles)}</div>
        {hasVisibleFiles && (
          <button type="button" className="desktop-sidebar-tab-action desktop-changes-tree-toggle"
            aria-label="Changed files" title={treeOpen ? "Hide changed files tree" : "Show changed files tree"} aria-pressed={treeOpen} onClick={onToggleTree}>
            <span className="desktop-changes-tree-icon" aria-hidden="true">
              <Folders size={17} />
              <GitBranch className="desktop-changes-tree-badge" size={11} strokeWidth={2.5} />
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
