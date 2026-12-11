import {
  useCallback,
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
  Cloud,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Image,
  Images,
  Loader2,
  Laptop,
} from "lucide-react";
import type {
  HostedSessionPullRequestsResponse,
  RepositoryReadRepository,
} from "@legioncode/sdk";
import type {
  HostedSessionPullRequest,
  LocalTurnConfigurationOptions,
} from "@repo/platform-protocol";
import { LocalExecutionDetails } from "../environment/LocalExecutionDetails.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { cn } from "../classnames.js";
import { shouldIgnoreGlobalKeyDown } from "../hooks/global-keydown.js";
import { getVisibleFocusTargets } from "../hooks/modal-focus.js";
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
  changedFileCount?: number;
  /** Desktop owns this chord; browsers may reserve it for the bookmarks bar. */
  enableKeyboardShortcut?: boolean;
  /** Show the supplied native branch without advertising an unavailable change command. */
  readOnlyBranch?: boolean;
  /** Null omits the section. Undefined means a session lookup is pending. */
  pullRequestResult?: HostedSessionPullRequestsResponse | null;
  onRetryPullRequests?: () => void;
  savedSources?: EnvironmentSavedSources;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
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
  const [isBranchOpen, setIsBranchOpen] = useState(false);
  const id = useId();
  const panelId = `environment-summary-${id}`;
  const tooltipId = `environment-summary-tooltip-${id}`;
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
  const branchPanelRef = useRef<HTMLDivElement>(null);
  const inline = Boolean(layout?.inlineVisible && layout.inlineTarget);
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
    registerTrigger?.(element);
  }, [registerTrigger]);
  const panelPosition = useViewportPopoverPosition(isOpen, triggerRef, panelRef, { gap: 12 });
  const branchPanelPosition = useViewportPopoverPosition(
    isBranchOpen && Boolean(props.repo), branchTriggerRef, branchPanelRef,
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
  useOutsideDismiss(rootRef, isOpen || isBranchOpen, close, { additionalRefs });
  useEffect(() => { setIsBranchOpen(false); }, [layout?.inlineEligible]);
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) props.onOpen?.();
    wasVisible.current = visible;
  }, [visible, props.onOpen]);
  useLayoutEffect(() => {
    if (!isOpen) return;
    // Positioning first reveals the measured popup; focus after that layout flush.
    const frame = window.requestAnimationFrame(() => {
      if (panelRef.current?.isConnected)
        (getVisibleFocusTargets(panelRef.current)[0] ?? panelRef.current).focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, layout?.overlayTarget]);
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
      if (!isOpen && !isBranchOpen && !(inline && panelRef.current?.contains(document.activeElement))) return;
      event.preventDefault();
      if (isBranchOpen) {
        setIsBranchOpen(false);
        branchTriggerRef.current?.focus();
      } else {
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [close, inline, isBranchOpen, isOpen, shortcutEnabled, toggleSummary, tooltipOpen, usesCommand, visible]);
  const panel = visible ? (
    <EnvironmentPanel
      {...props}
      inline={inline}
      panelId={panelId}
      onClose={close}
      panelRef={panelRef}
      panelPosition={inline ? undefined : panelPosition}
      branchTriggerRef={branchTriggerRef}
      isBranchOpen={isBranchOpen}
      onOpenBranch={() => setIsBranchOpen((current) => !current)}
    />
  ) : null;
  const branchPanel = isBranchOpen && props.repo
    ? props.renderBranchPanel?.({ panelRef: branchPanelRef, style: branchPanelPosition, onClose: () => setIsBranchOpen(false) })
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
          visible && "bg-white/10 text-white",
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
      {inline && layout?.inlineTarget
        ? createPortal(panel, layout.inlineTarget)
        : layout?.overlayTarget ? createPortal(panel, layout.overlayTarget) : panel}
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
        "lc-summary-card min-w-0 overflow-y-auto overscroll-contain",
        inline ? "w-full" : "fixed left-0 top-0 z-[120]",
      )}
      style={panelPosition}
    >
      <EnvironmentActions
        {...props}
        onOpenChanges={closeAfter(props.onOpenChanges)}
        onOpenCommit={closeAfter(props.onOpenCommit)}
        onOpenSources={closeAfter(props.onOpenSources)}
      />
    </div>
  );
}

interface EnvironmentActionsProps extends EnvironmentSummaryMenuProps {
  onOpenBranch: () => void;
  isBranchOpen: boolean;
  branchTriggerRef: RefObject<HTMLButtonElement | null>;
}

function EnvironmentActions(props: EnvironmentActionsProps) {
  const {
    repo,
    branch,
    changedFileCount,
    pullRequestResult,
    onOpenBranch,
    onOpenChanges,
    onOpenCommit,
  } = props;
  const hasEnvironmentActions = Boolean(
    onOpenChanges || (repo && (props.onBranchChange || props.readOnlyBranch)) ||
    (changedFileCount && onOpenCommit),
  );
  const savedSources = props.savedSources ?? EMPTY_SOURCES;
  const showSources =
    savedSources.status !== "ready" || savedSources.images.length > 0;
  const hasExecutionDetails = Boolean(
    props.commandExecution?.plan || props.commandExecution?.build,
  );
  return (
    <div className="divide-y divide-white/[0.08] [&>*]:py-2.5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
      <PullRequestSection
        key={pullRequestResult?.sessionId}
        result={pullRequestResult}
        onRetry={props.onRetryPullRequests}
      />
      {showSources ? (
        <SourcesSummary
          sources={savedSources}
          onOpenSources={props.onOpenSources}
        />
      ) : null}
      {hasEnvironmentActions ? (
        <section aria-label="Repository">
          <BranchAction
            repo={repo}
            branch={branch}
            onToggle={onOpenBranch}
            enabled={Boolean(props.onBranchChange)}
            expanded={props.isBranchOpen}
            readOnly={props.readOnlyBranch}
            triggerRef={props.branchTriggerRef}
          />
          {onOpenChanges ? (
            <ChangesAction count={changedFileCount} onClick={onOpenChanges} />
          ) : null}
          {onOpenCommit && changedFileCount !== undefined && changedFileCount > 0 ? (
            <SummaryButton icon={<GitCommitHorizontal size={16} />} label="Commit or push" onClick={onOpenCommit} />
          ) : null}
        </section>
      ) : null}
      <section aria-label="Environment">
        <SectionHeading>Environment</SectionHeading>
        {hasExecutionDetails && (
          <details className="group">
            <summary className={cn(summaryRowClass, summaryActionClass, "cursor-pointer list-none")}>
              <Laptop size={16} className={summaryIconClass} />
              <span className="flex-1">Local execution</span>
              <ChevronDown size={15} className="group-open:rotate-180" />
            </summary>
            <LocalExecutionDetails commandExecution={props.commandExecution} />
          </details>
        )}
        <CloudEnvironmentSection />
      </section>
    </div>
  );
}

const EMPTY_SOURCES: EnvironmentSavedSources = {
  images: [],
  status: "ready",
  error: null,
};

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex min-h-11 items-center justify-between gap-2 text-base font-normal text-neutral-400">
      {children}
    </h3>
  );
}

function CloudEnvironmentSection() {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <SummaryButton
        icon={<Cloud size={16} />}
        label="Cloud"
        detail={expanded ? "Close" : "Edit"}
        expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      />
      {expanded ? (
        <p className="pb-1.5 pl-10 pr-2.5 text-xs text-zinc-400">
          No cloud environments configured.
        </p>
      ) : null}
    </>
  );
}

function SourcesSummary({
  sources,
  onOpenSources,
}: {
  sources: EnvironmentSavedSources;
  onOpenSources?: () => void;
}) {
  const sourceCount = sources.images.length;
  const statusMessage =
    sources.status === "partial"
      ? "Some saved sources could not be loaded."
      : sources.status === "failed"
        ? "Saved sources could not be loaded."
        : sources.status === "recovery-required"
          ? "Saved chat history needs recovery."
          : null;

  return (
    <section aria-label="Sources">
      <SectionHeading>
        Sources
        {sources.status === "loading" ? (
          <SummaryLoading label="Loading saved sources" />
        ) : null}
      </SectionHeading>
      {sourceCount > 0 ? (
        <ul>
          {sources.images.slice(0, 3).map((image) => (
            <li
              key={image.id}
              className={summaryRowClass}
              title={image.name}
            >
              <span className={cn(summaryIconClass, "overflow-hidden rounded border border-zinc-700 bg-zinc-900")}>
                {image.src ? (
                  <img
                    src={image.src}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  <Image
                    size={15}
                    className="text-zinc-500"
                    aria-hidden="true"
                  />
                )}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {image.name}
              </span>
            </li>
          ))}
          {sourceCount > 3 && !onOpenSources ? (
            <li className="px-2.5 py-1 text-xs text-zinc-400">
              +{sourceCount - 3} more
            </li>
          ) : null}
        </ul>
      ) : null}
      {statusMessage || sources.error ? (
        <p role="status" className="px-2.5 py-1 text-xs text-zinc-400">
          {sources.error || statusMessage}
        </p>
      ) : null}
      {onOpenSources ? (
        <SummaryButton
          icon={<Images size={16} />}
          label="View all"
          onClick={onOpenSources}
        />
      ) : null}
    </section>
  );
}

function ChangesAction({
  count,
  onClick,
}: {
  count?: number;
  onClick: () => void;
}) {
  return (
    <SummaryButton
      icon={<FileDiff size={15} />}
      label="Changes"
      detail={count === undefined ? undefined : `${count}`}
      onClick={onClick}
    />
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
      {result?.status === "available" ? (
        <PullRequestRows pullRequests={result.pullRequests} />
      ) : null}
    </section>
  );
}

function PullRequestRows({
  pullRequests,
}: {
  pullRequests: HostedSessionPullRequest[];
}) {
  const [showMerged, setShowMerged] = useState(false);
  const merged = pullRequests.filter((pullRequest) => pullRequest.state === "merged");
  const other = pullRequests.filter((pullRequest) => pullRequest.state !== "merged");
  return (
    <>
      {other.map((pullRequest) => (
        <PullRequestLink key={pullRequest.url} pullRequest={pullRequest} />
      ))}
      {merged.length ? (
        <SummaryButton
          icon={<GitMerge size={16} />}
          label="Merged PRs"
          expanded={showMerged}
          chevron
          onClick={() => setShowMerged((open) => !open)}
        />
      ) : null}
      {showMerged
        ? merged.map((pullRequest) => (
            <div key={pullRequest.url} className="pl-6"><PullRequestLink pullRequest={pullRequest} /></div>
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
  return (
    <a
      href={url}
      data-conversation-link=""
      target="_blank"
      rel="noreferrer"
      title={`${label} · #${number} ${title}`}
      className={cn(summaryRowClass, summaryActionClass)}
    >
      <span className={cn(summaryIconClass, color)} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="sr-only">#{number} · {label}</span>
    </a>
  );
}

function SummaryLoading({ label }: { label: string }) {
  return (
    <span role="status">
      <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

const summaryRowClass =
  "flex min-h-11 w-full min-w-0 items-center gap-3 py-1.5 text-left text-base text-neutral-200";
const summaryIconClass =
  "grid size-6 shrink-0 place-items-center text-neutral-400";
const summaryActionClass =
  "rounded-lg transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500";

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
  detail?: string;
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
        <span className="shrink-0 text-sm tabular-nums text-neutral-400">{detail}</span>
      ) : null}
      {chevron ? (
        <ChevronDown
          size={15}
          className={cn(
            "shrink-0 text-zinc-400 transition-transform",
            expanded ? "" : "-rotate-90",
          )}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}
