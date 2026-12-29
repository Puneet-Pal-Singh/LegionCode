import { SummaryGitActions } from "./GitActionSplit.js";
import { EnvironmentSummaryRow } from "./EnvironmentTab.js";
import { InspectionContext, InspectionMenu } from "./CloudInspection.js";
import { ChangeStats } from "../conversation/chat-message/DiffStatistics.js";
import { useSummaryContent } from "./SummaryContent.js";
import { SummaryFiles } from "./SummaryFiles.js";
import { SectionHeading, SummarySection, SummaryLoading, summaryRowClass, summaryActionClass, summaryIconClass, summarySectionsClass } from "./SummaryRows.js";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  FileDiff,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Laptop,
} from "lucide-react";
import type {
  HostedSessionPullRequestsResponse,
  RepositoryReadRepository,
} from "@legioncode/sdk";
import type {
  HostedSessionPullRequest,
} from "@repo/platform-protocol";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { cn } from "../classnames.js";
import { shouldIgnoreGlobalKeyDown } from "../hooks/global-keydown.js";
import { useWorkspaceSummaryLayout } from "./WorkspaceSummaryLayout.js";
import type { ChatImagePreview } from "../conversation/ChatImageGallery.js";

export interface EnvironmentSavedSources {
  images: ChatImagePreview[];
  status: "loading" | "ready" | "partial" | "failed" | "recovery-required";
  error: string | null;
}

export interface EnvironmentBranchPanelContext {
  panelRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  onClose: () => void;
}

export interface EnvironmentSummaryMenuProps {
  repo: Pick<RepositoryReadRepository, "default_branch"> | null;
  branch: string;
  reviewFiles?: readonly { additions: number | null; deletions: number | null }[];
  /** Desktop owns this chord; browsers may reserve it for the bookmarks bar. */
  enableKeyboardShortcut?: boolean;
  /** Show the supplied native branch without advertising an unavailable change command. */
  readOnlyBranch?: boolean;
  /** Null omits the section. Undefined means a session lookup is pending. */
  pullRequestResult?: HostedSessionPullRequestsResponse | null;
  onRetryPullRequests?: () => void;
  savedSources?: EnvironmentSavedSources;
  location: { kind: "local"; name: string; actions?: ReactNode } | { kind: "cloud"; name: string };
  onBranchChange?: (branch: string) => void;
  onOpenChanges?: () => void;
  onOpenCommit?: () => void;
  onOpenSources?: () => void;
  onOpen?: () => void;
  renderBranchPanel?: (context: EnvironmentBranchPanelContext) => ReactNode;
}

export function EnvironmentSummaryMenu(props: EnvironmentSummaryMenuProps) {
  const layout = useWorkspaceSummaryLayout();
  const [localOpen, setLocalOpen] = useState(false);
  const [branchOpen, setIsBranchOpen] = useState(false);
  const canSwitchBranch = Boolean(props.repo && props.onBranchChange && props.renderBranchPanel);
  const isBranchOpen = canSwitchBranch && branchOpen;
  const id = useId();
  const panelId = `environment-summary-${id}`;
  const tooltipId = `environment-summary-tooltip-${id}`;
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
  const branchPanelRef = useRef<HTMLDivElement>(null);
  const inline = Boolean(layout?.inlineVisible);
  const isOpen = layout ? !layout.inlineEligible && layout.popupOpen : localOpen;
  const visible = inline || isOpen;
  const shortcutEnabled = props.enableKeyboardShortcut === true;
  const usesCommand = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  const setHasSummary = layout?.setHasSummary;
  const registerTrigger = layout?.registerTrigger;
  const dismissPopup = layout?.dismissPopup;
  const togglePopup = layout?.toggle;
  useLayoutEffect(() => {
    setHasSummary?.(true);
    return () => {
      setHasSummary?.(false);
      dismissPopup?.();
    };
  }, [setHasSummary, dismissPopup]);
  const bindTrigger = useCallback((element: HTMLButtonElement | null) => {
    triggerRef.current = element;
    headerRef.current = element?.closest("header") ?? null;
    registerTrigger?.(element);
  }, [registerTrigger]);
  // Changing a React portal's container would remount every disclosure and preview.
  // Move one container between the rail and overlay before measuring the popup.
  const [mount] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const target = inline ? layout?.inlineTarget : layout?.overlayTarget;
  useLayoutEffect(() => {
    if (!visible || !target || !mount) return;
    mount.className = "contents";
    target.appendChild(mount);
    return () => mount.remove();
  }, [visible, target, mount]);
  // Opening or resizing Sources moves the trigger without resizing the window.
  const panelPosition = useViewportPopoverPosition(isOpen, triggerRef, panelRef, {
    gap: 6, preferredWidth: 300, minWidth: 230, keepTriggerVisible: true, sideBoundaryRef: headerRef,
  });
  const branchPanelPosition = useViewportPopoverPosition(
    isBranchOpen, branchTriggerRef, branchPanelRef,
    { placement: "left", sideBoundaryRef: panelRef, gap: 6, keepTriggerVisible: true },
  );
  const close = useCallback(() => {
    setLocalOpen(false);
    dismissPopup?.();
    setIsBranchOpen(false);
  }, [dismissPopup]);
  const toggleSummary = useCallback(() => {
    setTooltipOpen(false);
    setIsBranchOpen(false);
    if (togglePopup) togglePopup();
    else setLocalOpen((open) => !open);
  }, [togglePopup]);
  const additionalRefs = useMemo(() => [panelRef, branchPanelRef], []);
  const branchRefs = useMemo(() => [branchTriggerRef], []);
  const dismissBranch = useCallback(() => setIsBranchOpen(false), []);
  const returnFromBranch = useCallback(() => {
    dismissBranch();
    branchTriggerRef.current?.focus();
  }, [dismissBranch]);
  useOutsideDismiss(rootRef, isOpen, close, { additionalRefs });
  useOutsideDismiss(branchPanelRef, isBranchOpen, dismissBranch, { additionalRefs: branchRefs });
  useEffect(dismissBranch, [layout?.inlineEligible, canSwitchBranch, dismissBranch]);
  useEffect(() => {
    if (!isOpen && !isBranchOpen) return;
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest('dialog[open], [aria-modal="true"]') ||
          branchPanelRef.current?.contains(target)) return;
      if (isBranchOpen && !branchTriggerRef.current?.contains(target)) dismissBranch();
      if (isOpen && !panelRef.current?.contains(target) && !rootRef.current?.contains(target)) close();
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [isOpen, isBranchOpen, dismissBranch, close]);
  const wasVisible = useRef(false);
  useLayoutEffect(() => {
    if (visible && !wasVisible.current) props.onOpen?.();
    wasVisible.current = visible;
  }, [visible, props.onOpen]);
  useLayoutEffect(() => {
    if (!isOpen && !isBranchOpen) return;
    // Positioning first reveals the measured popup; focus after that layout flush.
    const frame = window.requestAnimationFrame(() => {
      const panel = isBranchOpen ? branchPanelRef.current : panelRef.current;
      if (!panel?.isConnected || panel.contains(document.activeElement)) return;
      const first = panel.querySelector<HTMLElement>("a[href], button:enabled, input:enabled, summary");
      (first ?? panel).focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, isBranchOpen, layout?.overlayTarget]);
  useEffect(() => {
    if (!visible && !isBranchOpen && !tooltipOpen && !shortcutEnabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreGlobalKeyDown(event)) return;
      const modifierPressed = usesCommand
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      const summaryShortcut = shortcutEnabled && modifierPressed && event.shiftKey &&
        !event.altKey && event.key.toLowerCase() === "b";
      if (summaryShortcut) {
        const trigger = triggerRef.current;
        const modal = document.activeElement?.closest('[aria-modal="true"]');
        if (!trigger || trigger.closest("[inert]") || (modal && !modal.contains(trigger))) return;
        event.preventDefault();
        if (event.repeat) return;
        toggleSummary();
        if (visible && (panelRef.current?.contains(document.activeElement) ||
            branchPanelRef.current?.contains(document.activeElement))) trigger.focus();
        return;
      }
      if (event.key !== "Escape") return;
      setTooltipOpen(false);
      const focusInside = panelRef.current?.contains(document.activeElement) ||
        triggerRef.current === document.activeElement;
      if (!isOpen && !isBranchOpen && !(inline && focusInside)) return;
      event.preventDefault();
      if (isBranchOpen) {
        returnFromBranch();
      } else {
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [close, inline, isBranchOpen, isOpen, returnFromBranch, shortcutEnabled, toggleSummary, tooltipOpen, usesCommand, visible]);
  const panel = visible ? (
    <EnvironmentPanel
      {...props}
      inline={inline}
      panelId={panelId}
      inspectionTrigger={triggerRef}
      onClose={close}
      panelRef={panelRef}
      panelPosition={inline ? undefined : panelPosition}
      branchTriggerRef={branchTriggerRef}
      isBranchOpen={isBranchOpen}
      onOpenBranch={() => setIsBranchOpen((current) => !current)}
    />
  ) : null;
  const branchPanel = isBranchOpen && props.repo
    ? props.renderBranchPanel?.({
        panelRef: branchPanelRef, style: { ...branchPanelPosition, zIndex: 130 }, onClose: returnFromBranch,
      })
    : null;
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={bindTrigger}
        type="button"
        onClick={toggleSummary}
        onPointerEnter={(event) => {
          if (!visible && event.pointerType !== "touch") setTooltipOpen(true);
        }}
        onPointerLeave={(event) => {
          if (!event.currentTarget.matches(":focus-visible")) setTooltipOpen(false);
        }}
        onFocus={(event) => {
          if (!visible && event.currentTarget.matches(":focus-visible")) setTooltipOpen(true);
        }}
        onBlur={() => setTooltipOpen(false)}
        aria-label="Toggle environment summary"
        aria-expanded={visible}
        aria-haspopup={layout?.inlineEligible ? undefined : "dialog"}
        aria-controls={panelId}
        aria-describedby={tooltipOpen ? tooltipId : undefined}
        aria-keyshortcuts={shortcutEnabled ? `${usesCommand ? "Meta" : "Control"}+Shift+B` : undefined}
        className={cn(
          "grid size-10 place-items-center rounded-full text-zinc-400 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-1 focus-visible:ring-zinc-500",
          visible && "bg-[rgb(var(--lc-composer-rgb))] text-white",
        )}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="4.5" cy="5.5" r="2.5" />
          <circle cx="4.5" cy="14.5" r="2.5" />
          <path d="M11 5.5h7M11 14.5h7" />
        </svg>
      </button>
      {tooltipOpen ? (
        <div
          id={tooltipId}
          role="tooltip"
          className="pointer-events-none absolute right-0 top-full z-[125] mt-1 flex items-center gap-2 whitespace-nowrap rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-sm text-white shadow-lg"
        >
          Toggle summary
          {shortcutEnabled ? (
            <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 font-sans text-zinc-300">
              {usesCommand ? "⇧⌘B" : "Ctrl+Shift+B"}
            </kbd>
          ) : null}
        </div>
      ) : null}
      {layout && mount ? createPortal(panel, mount) : panel}
      {layout?.overlayTarget ? createPortal(branchPanel, layout.overlayTarget) : branchPanel}
    </div>
  );
}

function EnvironmentPanel({
  onClose, panelRef, panelPosition, inline, panelId, ...props
}: EnvironmentActionsProps & {
  onClose: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
  panelPosition?: CSSProperties;
  inline?: boolean;
  panelId: string;
}) {
  const closeAfter = (action?: () => void) => action && (() => {
    action();
    onClose();
  });
  return (
    <div
      ref={panelRef}
      id={panelId}
      role={inline ? "region" : "dialog"}
      tabIndex={inline ? undefined : -1}
      aria-label="Environment summary"
      className={cn(
        "ui-surface-popover min-w-0 overflow-y-auto overscroll-contain bg-[var(--lc-color-surface-elevated)] p-3",
        inline ? "w-full" : "fixed left-0 top-0 z-[120]",
      )}
      style={panelPosition}
    >
      <EnvironmentActions
        {...props}
        onClose={onClose}
        onOpenChanges={closeAfter(props.onOpenChanges)}
        onOpenCommit={closeAfter(props.onOpenCommit)}
      />
    </div>
  );
}

interface EnvironmentActionsProps extends EnvironmentSummaryMenuProps {
  inspectionTrigger: RefObject<HTMLButtonElement | null>;
  onOpenBranch: () => void;
  isBranchOpen: boolean;
  branchTriggerRef: RefObject<HTMLButtonElement | null>;
}

function EnvironmentActions(props: EnvironmentActionsProps & { onClose: () => void }) {
  const {
    repo,
    branch,
    reviewFiles,
    pullRequestResult,
    onOpenBranch,
    onOpenChanges,
    onOpenCommit,
  } = props;
  const { conversation } = useSummaryContent();
  const latest = reviewFiles === undefined ? conversation?.completedTurnReview : undefined;
  const review = latest?.turnId && !latest.error && latest.files.length ? latest : null;
  const files = reviewFiles ?? review?.files ?? [];
  const totals = files.reduce<{ additions: number; deletions: number }>((sum, file) => ({
    additions: sum.additions + (file.additions ?? 0),
    deletions: sum.deletions + (file.deletions ?? 0),
  }), { additions: 0, deletions: 0 });
  const showTotals = (totals.additions || totals.deletions) && files.every(f => f.additions != null && f.deletions != null);
  const openReview = review && conversation ? () => {
    if (!review.turnId) return;
    conversation.selectCanonicalTurnReview({ ...review, turnId: review.turnId });
    conversation.onReviewOpen?.();
    props.onClose();
  } : onOpenChanges;
  const branchEnabled = Boolean(props.onBranchChange && props.renderBranchPanel);
  const hasEnvironmentActions = Boolean(
    openReview || (repo && (branchEnabled || props.readOnlyBranch)) ||
    (files.length && onOpenCommit),
  );
  const { location } = props;
  const local = location.kind === "local";
  const inspector = useContext(InspectionContext);
  if (!local && inspector) {
    // Desktop supplies the selected review directly. Web session metadata can lag the displayed diff.
    const unpublished = inspector.turnId && pullRequestResult?.status === "available" &&
      pullRequestResult.sessionId === inspector.sessionId &&
      !pullRequestResult.pullRequests.some(pr => pr.publishedTurnId === inspector.turnId);
    const draft = unpublished && (reviewFiles !== undefined || review?.turnId === inspector.turnId)
      ? inspector.reviewDraft : undefined;
    return <InspectionMenu trigger={props.inspectionTrigger} close={props.onClose} branch={branch}>
      {openReview && <SummaryButton icon={<FileDiff size={16} />} label="Review changes" onClick={openReview}
        detail={showTotals ? <ChangeStats {...totals} /> : undefined} />}
      {repo && branchEnabled && <BranchAction repo={repo} branch={branch} onToggle={onOpenBranch}
        enabled expanded={props.isBranchOpen} readOnly={props.readOnlyBranch} triggerRef={props.branchTriggerRef} />}
      {files.length > 0 && <SummaryGitActions commit={onOpenCommit}
        draft={draft && (() => { props.onClose(); draft(); })} />}
      <PullRequestSection key={pullRequestResult?.sessionId} result={pullRequestResult} onRetry={props.onRetryPullRequests}/>
      <SummaryFiles savedSources={props.savedSources} onOpenSources={props.onOpenSources} onClose={props.onClose}/>
    </InspectionMenu>;
  }
  return (
    <div className={summarySectionsClass}>
      {local ? <section aria-label="Computer">
        {location.actions ? <div className="px-2">{location.actions}</div> : <div className={summaryRowClass}>
          <Laptop className={summaryIconClass} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={location.name}>{location.name}</span>
        </div>}
      </section> : <EnvironmentSummaryRow close={props.onClose} />}
      {hasEnvironmentActions ? (
        <section aria-label="Repository">
          <SectionHeading>Changes</SectionHeading>
          <BranchAction
            repo={repo}
            branch={branch}
            onToggle={onOpenBranch}
            enabled={branchEnabled}
            expanded={props.isBranchOpen}
            readOnly={props.readOnlyBranch}
            triggerRef={props.branchTriggerRef}
          />
          {files.length > 0 && <SummaryGitActions commit={onOpenCommit} />}
          {openReview && (
            <SummaryButton icon={<FileDiff size={16} />} label="Review changes" onClick={openReview}
              detail={showTotals ? <ChangeStats {...totals} /> : undefined} />
          )}
        </section>
      ) : null}
      <PullRequestSection
        key={pullRequestResult?.sessionId}
        result={pullRequestResult}
        onRetry={props.onRetryPullRequests}
      />
      <SummaryFiles savedSources={props.savedSources} onOpenSources={props.onOpenSources} onClose={props.onClose} />
    </div>
  );
}

function BranchAction({
  repo,
  branch,
  onToggle,
  enabled,
  expanded,
  readOnly,
  triggerRef,
}: {
  repo: Pick<RepositoryReadRepository, "default_branch"> | null;
  branch: string;
  onToggle: () => void;
  enabled: boolean;
  expanded: boolean;
  readOnly?: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  if (!repo || (!enabled && !readOnly)) return null;
  return (
    <SummaryButton
      buttonRef={triggerRef}
      icon={<GitBranch size={16} />}
      label={branch || repo.default_branch}
      disabled={!enabled}
      chevron={enabled}
      expanded={enabled ? expanded : undefined}
      onClick={onToggle}
    />
  );
}

function PullRequestSection({
  result,
  onRetry,
}: {
  result: HostedSessionPullRequestsResponse | null | undefined;
  onRetry?: () => void;
}) {
  if (
    result === null ||
    (result?.status === "unavailable" && !onRetry) ||
    (result?.status === "available" && result.pullRequests.length === 0)
  ) {
    return null;
  }
  if (result?.status === "available") {
    return <SummarySection label="Pull requests" count={result.pullRequests.length}>
      <PullRequestRows pullRequests={result.pullRequests} />
    </SummarySection>;
  }
  return (
    <section aria-label="Pull requests">
      <SectionHeading>
        Pull requests
        {!result ? <SummaryLoading label="Loading pull requests" /> : null}
      </SectionHeading>
      {result?.status === "unavailable" ? (
        <div className={summaryRowClass}>
          <span className={summaryIconClass} aria-hidden="true">
            <GitPullRequest size={16} />
          </span>
          <span role="status" className="flex-1 text-zinc-400">
            Unavailable
          </span>
          {onRetry ? (
            <button
              type="button"
              className="rounded-md px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
              onClick={onRetry}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PullRequestRows({
  pullRequests,
}: {
  pullRequests: HostedSessionPullRequest[];
}) {
  const [showAll, setShowAll] = useState(false);
  const limit = 5;
  const [showMerged, setShowMerged] = useState(false);
  const merged = pullRequests.filter((pullRequest) => pullRequest.state === "merged");
  const other = pullRequests.filter((pullRequest) => pullRequest.state !== "merged");
  return (
    <>
      {other.slice(0, showAll ? undefined : limit).map((pullRequest) => (
        <PullRequestLink key={pullRequest.url} pullRequest={pullRequest} />
      ))}
      {other.length > limit && (
        <button
          type="button"
          aria-expanded={showAll}
          className={cn(summaryRowClass, summaryActionClass, "text-neutral-400")}
          onClick={() => setShowAll(open => !open)}
        >
          {showAll ? "Show less" : `Show ${other.length - limit} more`}
        </button>
      )}
      {merged.length ? (
        <button
          type="button"
          aria-expanded={showMerged}
          className={cn(summaryRowClass, summaryActionClass, "group/merged text-neutral-400")}
          onClick={() => setShowMerged((open) => !open)}
        >
          <GitMerge className={summaryIconClass} aria-hidden="true" />
          Merged PRs
          <ChevronDown size={15} aria-hidden="true" className={showMerged
            ? "opacity-0 group-hover/merged:opacity-100 group-focus-visible/merged:opacity-100 [@media(hover:none)]:opacity-100"
            : "-rotate-90"} />
        </button>
      ) : null}
      {showMerged
        ? merged.map((pullRequest) => (
            <div key={pullRequest.url} className="pl-6">
              <PullRequestLink pullRequest={pullRequest} />
            </div>
          ))
        : null}
    </>
  );
}

const pullRequestStates = {
  open: { Icon: GitPullRequest, label: "Open", color: "text-emerald-400" },
  draft: { Icon: GitPullRequestDraft, label: "Draft", color: "text-zinc-400" },
  closed: { Icon: GitPullRequestClosed, label: "Closed", color: "text-zinc-400" },
  merged: { Icon: GitMerge, label: "Merged", color: "text-violet-400" },
};

function PullRequestLink({
  pullRequest,
}: {
  pullRequest: HostedSessionPullRequest;
}) {
  const { number, title, url, state, draft } = pullRequest;
  const { Icon, label, color } =
    pullRequestStates[state === "open" && draft ? "draft" : state];
  // Desktop opens verified PRs through its native link handler.
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={`${label} · #${number} ${title}`}
      className={cn(summaryRowClass, summaryActionClass)}
    >
      <span className={cn(summaryIconClass, color)} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="lc-summary-title" dir="auto">{title}</span>
      <span className="sr-only">#{number} · {label}</span>
    </a>
  );
}

function SummaryButton({
  icon,
  label,
  detail,
  chevron,
  expanded,
  onClick,
  buttonRef,
  disabled = false,
}: {
  icon: ReactNode;
  label: string;
  detail?: ReactNode;
  chevron?: boolean;
  expanded?: boolean;
  onClick: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      aria-expanded={expanded}
      onClick={onClick}
      className={cn(summaryRowClass, !disabled && summaryActionClass)}
    >
      <span className={summaryIconClass} aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail ? (
        <span className="shrink-0 text-[length:var(--lc-text-meta)] tabular-nums text-zinc-400">{detail}</span>
      ) : null}
      {chevron ? (
        <ChevronDown
          size={15}
          className={cn(
            "shrink-0 text-zinc-400 transition-transform",
            expanded && "rotate-180",
          )}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}
