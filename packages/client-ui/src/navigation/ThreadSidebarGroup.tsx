import { useThreadNavigation } from "./ThreadNavigation.js";
import { InlineThreadTitle } from "./InlineThreadTitle.js";
import { ActivityProjectMark, ActivityHarnessMark, activityHarnessName } from "./ActivityMarks.js";
import { ProjectRow, type ProjectActions } from "./ProjectRow.js";
import { layoutRect, layoutViewport } from "../layoutGeometry.js";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Check,
  CircleCheck,
  CircleStop,
  Cloud,
  Laptop,
  GitPullRequestClosed,
  Folder,
  GitMerge,
  GitPullRequest,
  Activity,
  LoaderCircle,
  MessageCircle,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  ChevronDown,
  type LucideIcon,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import type { HostedSessionPullRequestsResponse, SidebarChatBranch, sidebarChatTree, ThreadSidebarDisplayStatus, ThreadSidebarItem } from "@legioncode/sdk";
import type { SectionActions } from "./SectionMenu.js";
import { ThreadActionsMenu } from "./ThreadActionsMenu.js";
import type { SidebarActivitySection } from "./useThreadSidebarActivity.js";

export interface ThreadSidebarEntry {
  item: ThreadSidebarItem;
  workspaceLabel: string;
}

type WorkspaceSelectionId = string;

type SidebarAction = "archive" | "unpin";

export interface ThreadSidebarGroupProps {
  label: string;
  sectionMenu?: (item: ThreadSidebarItem) => SectionActions;
  chatLinks?: ReadonlyMap<string, string | undefined>;
  projectButtonRef?: (element: HTMLButtonElement | null) => void;
  workspaceSelectionId?: WorkspaceSelectionId;
  expanded?: boolean;
  onToggle?: () => void;
  branches?: ReadonlyMap<string, SidebarChatBranch>;
  activityHeadings?: ReturnType<typeof sidebarChatTree>["headings"];
  onToggleChat?: (id: string) => void;
  placement?: "local" | "hosted" | null;
  showWorkspaceLabel?: boolean;
  pinnedGroup?: boolean;
  localMachineName?: string;
  activitySection?: SidebarActivitySection;
  activityReviewPendingId?: string | null;
  entries: ThreadSidebarEntry[];
  startIndex: number;
  focusedIndex: number;
  rowRefs: Map<string, HTMLButtonElement>;
  pendingAction: { selectionId: string; action: SidebarAction } | null;
  compactRows: boolean;
  onFocus: (index: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number, item: ThreadSidebarItem) => void;
  onSelect: (selectionId: string) => void;
  previewSelectionId: string | null;
  onPreviewOpen: (selectionId: string) => void;
  onPreviewClose: (selectionId: string) => void;
  onPin?: (selectionId: string) => void | Promise<void>;
  onUnpin?: (selectionId: string) => void | Promise<void>;
  onArchive?: (selectionId: string) => void | Promise<void>;
  onUnarchive?: (selectionId: string) => void | Promise<void>;
  onSettle?: (item: ThreadSidebarItem) => void;
  onRestore?: (item: ThreadSidebarItem) => void;
  onMarkRead?: (id: string) => void | Promise<void>;
  onRenameSession?: (selectionId: string, title: string) => Promise<void>;
  threadMutationUnavailableReason?: (selectionId: string, action: "organize" | "edit") => string | undefined;
  pullRequestsBySessionId?: ReadonlyMap<string, HostedSessionPullRequestsResponse>;
  pullRequestUnavailableReason?: string;
  onVisibleSelectionChange?: (selectionId: string, visible: boolean) => void;
  archived?: boolean;
  requestAction: (action: SidebarAction, selectionId: string) => void;
  cancelAction: () => void;
  onCreate?: () => void;
  project?: ProjectActions;
  onRemoveWorkspace?: (workspaceSelectionId: WorkspaceSelectionId) => void | Promise<void>;
  hasMore?: boolean;
  onShowMore?: () => void;
}

interface StatusVisual {
  label: string;
  icon: LucideIcon;
  className: string;
}

type RowStatus = ThreadSidebarDisplayStatus | "needs_input" | "stopped";

const STATUS_VISUALS: Partial<Record<RowStatus, StatusVisual>> = {
  running: { label: "Working", icon: Activity, className: "text-sky-300" },
  waiting_for_approval: { label: "Needs you", icon: AlertCircle, className: "text-amber-300" },
  needs_input: { label: "Needs you", icon: AlertCircle, className: "text-amber-300" },
  completed: { label: "Done", icon: CircleCheck, className: "text-emerald-400" },
  failed: { label: "Failed", icon: AlertCircle, className: "text-red-400" },
  stopped: { label: "Stopped", icon: CircleStop, className: "text-zinc-400" },
};

function getRelativeTime(updatedAt: string): string {
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return "--";
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d`;
  return `${Math.floor(seconds / 604_800)}w`;
}

function PullRequestMark({ state }: { state: "open" | "merged" | "closed" }) {
  const Icon = state === "merged" ? GitMerge : state === "closed" ? GitPullRequestClosed : GitPullRequest;
  const color = state === "merged" ? "text-violet-400" : state === "closed" ? "text-red-400" : "text-emerald-400";
  return <Icon size={14} className={`shrink-0 ${color}`} aria-label={`${state} pull request`} />;
}

// Align late arrivals and remounted rows to the same document timeline.
function syncRunningGlyph(node: SVGSVGElement | null): void {
  for (const animation of node?.getAnimations?.() ?? []) {
    if (animation instanceof CSSAnimation && animation.animationName === "spin") animation.startTime = 0;
  }
}

function StatusIndicator({ status, activity }: { status: RowStatus; activity: boolean }): React.ReactElement | null {
  const visual = STATUS_VISUALS[status];
  if (!visual) return null;
  const StatusIcon = visual.icon;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium ${visual.className}`}
      data-testid={status === "waiting_for_approval" ? "task-status-label-needs_approval" : undefined}
      title={status === "waiting_for_approval" ? "Awaiting approval" : status === "needs_input" ? "Awaiting your answer" : undefined}
    >
      <StatusIcon
        data-testid={`task-status-${status}`}
        data-status-kind="icon"
        className="size-3"
        aria-hidden="true"
      />
      {status === "waiting_for_approval" && !activity ? "Awaiting approval" : visual.label}
    </span>
  );
}

export function ThreadSidebarGroup(props: ThreadSidebarGroupProps): React.ReactElement {
  const workspaceSelectionId = props.workspaceSelectionId;
  const expanded = props.expanded || !props.onToggle;
  const headings = (offset: number) => props.activityHeadings?.get(offset)?.map(({ key, title, count, expanded: open }) => (
    <li key={key}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => props.onToggleChat?.(key)}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left text-[length:var(--lc-text-body)] text-zinc-300 hover:bg-zinc-800/60 focus-visible:outline-2"
      >
        <ChevronDown size={15} aria-hidden className={open ? "shrink-0" : "shrink-0 -rotate-90"} />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="shrink-0 text-[length:var(--lc-text-meta)] tabular-nums text-zinc-400">{count}</span>
      </button>
    </li>
  )) ?? [];

  return (
    <section role="group" data-sidebar-owner={workspaceSelectionId} className="space-y-0.5" aria-label={props.label}>
      {workspaceSelectionId && props.onToggle && props.project && (
        <ProjectRow label={props.label} project={props.project} expanded={expanded} buttonRef={props.projectButtonRef}
          onToggle={props.onToggle} onCreate={props.onCreate} onArchive={props.onArchive}
          onRemove={props.onRemoveWorkspace ? () => props.onRemoveWorkspace?.(workspaceSelectionId) : undefined} />
      )}

      <div aria-hidden={!expanded || undefined} inert={!expanded}>
        <AnimatePresence initial={false}>
          {expanded ? (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.15 }} className="overflow-hidden">
              <ul role="group" aria-label={`${props.label} threads`} className="space-y-0.5">
                {props.entries.flatMap(({ item, workspaceLabel }, offset) => {
                  const index = props.startIndex + offset;
                  const confirming = props.pendingAction?.selectionId === item.selectionId
                    ? props.pendingAction.action : null;
                  const activityTime = props.activitySection && props.activitySection !== "working"
                    ? item.activityRun?.finishedAt
                    : undefined;
                  return [
                    ...headings(offset),
                    <ThreadSidebarRow
                      key={item.selectionId}
                      item={item}
                      branch={props.branches?.get(item.selectionId)}
                      onToggleChat={props.onToggleChat}
                      pinnedGroup={props.pinnedGroup}
                      workspaceLabel={workspaceLabel}
                      relativeTime={getRelativeTime(activityTime ?? item.updatedAt)}
                      showWorkspaceLabel={props.showWorkspaceLabel ?? !workspaceSelectionId}
                      localMachineName={props.localMachineName}
                      activitySection={props.activitySection}
                      activityReviewInProgress={Boolean(props.activityReviewPendingId)}
                      activityReviewPending={props.activityReviewPendingId === item.selectionId}
                      index={index}
                      focusedIndex={props.focusedIndex}
                      confirming={confirming}
                      onFocus={props.onFocus}
                      onKeyDown={props.onKeyDown}
                      sections={props.sectionMenu?.(item)}
                      chatLinks={props.chatLinks}
                      onSelect={props.onSelect}
                      previewSelectionId={props.previewSelectionId}
                      onPreviewOpen={props.onPreviewOpen}
                      onPreviewClose={props.onPreviewClose}
                      rowRefs={props.rowRefs}
                      onPin={props.onPin}
                      onUnpin={props.onUnpin}
                      onArchive={props.onArchive}
                      onUnarchive={props.onUnarchive}
                      onSettle={props.activitySection === "done" ? props.onSettle : undefined}
                      onRestore={props.activitySection === "settled" ? props.onRestore : undefined}
                      onMarkRead={props.onMarkRead}
                      onRenameSession={props.onRenameSession}
                      mutationUnavailableReason={props.threadMutationUnavailableReason?.(item.selectionId, "edit")}
                      organizeUnavailableReason={props.threadMutationUnavailableReason?.(item.selectionId, "organize")}
                      pullRequestResult={props.pullRequestsBySessionId?.get(item.selectionId)}
                      pullRequestUnavailableReason={props.pullRequestsBySessionId?.has(item.selectionId) ? undefined : props.pullRequestUnavailableReason}
                      onVisibleSelectionChange={props.onVisibleSelectionChange}
                      archived={props.archived}
                      compactRows={props.compactRows}
                      requestAction={props.requestAction}
                      cancelAction={props.cancelAction}
                    />,
                  ];
                })}
                {headings(props.entries.length)}
              </ul>
              {props.hasMore ? (
                <button
                  type="button"
                  onClick={props.onShowMore}
                  className={`mt-0.5 flex items-center gap-1.5 pr-2 font-normal text-zinc-400 transition-colors hover:text-zinc-200 ${props.archived
                    ? "min-h-10 pl-2 text-[length:var(--lc-text-meta)]"
                    : "min-h-11 text-[length:var(--lc-text-body)] " + (props.activitySection ? "pl-2" : "pl-11")}`}
                >
                  <span>Show more</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              ) : null}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </section>
  );
}

interface ThreadSidebarRowProps {
  branch?: SidebarChatBranch;
  onToggleChat?: ThreadSidebarGroupProps["onToggleChat"];
  sections?: SectionActions;
  chatLinks?: ThreadSidebarGroupProps["chatLinks"];
  item: ThreadSidebarItem;
  workspaceLabel: string;
  relativeTime: string;
  showWorkspaceLabel: boolean;
  pinnedGroup?: boolean;
  localMachineName?: string;
  activitySection?: SidebarActivitySection;
  activityReviewInProgress: boolean;
  activityReviewPending: boolean;
  index: number;
  focusedIndex: number;
  confirming: SidebarAction | null;
  compactRows: boolean;
  onFocus: (index: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number, item: ThreadSidebarItem) => void;
  onSelect: (selectionId: string) => void;
  previewSelectionId: string | null;
  onPreviewOpen: (selectionId: string) => void;
  onPreviewClose: (selectionId: string) => void;
  rowRefs: Map<string, HTMLButtonElement>;
  onPin?: (selectionId: string) => void | Promise<void>;
  onUnpin?: (selectionId: string) => void | Promise<void>;
  onArchive?: (selectionId: string) => void | Promise<void>;
  onUnarchive?: (selectionId: string) => void | Promise<void>;
  onSettle?: (item: ThreadSidebarItem) => void;
  onRestore?: (item: ThreadSidebarItem) => void;
  onMarkRead?: (id: string) => void | Promise<void>;
  onRenameSession?: (selectionId: string, title: string) => Promise<void>;
  mutationUnavailableReason?: string;
  organizeUnavailableReason?: string;
  pullRequestResult?: HostedSessionPullRequestsResponse;
  pullRequestUnavailableReason?: string;
  onVisibleSelectionChange?: (selectionId: string, visible: boolean) => void;
  archived?: boolean;
  requestAction: ThreadSidebarGroupProps["requestAction"];
  cancelAction: () => void;
}

function ThreadSidebarRow({
  branch,
  onToggleChat,
  chatLinks,
  sections,
  item,
  workspaceLabel,
  relativeTime,
  showWorkspaceLabel,
  pinnedGroup,
  localMachineName,
  activitySection,
  activityReviewInProgress,
  activityReviewPending,
  index,
  focusedIndex,
  confirming,
  onFocus,
  onKeyDown,
  onSelect,
  previewSelectionId,
  onPreviewOpen,
  onPreviewClose,
  rowRefs,
  onPin,
  onUnpin,
  onArchive,
  onUnarchive,
  onSettle,
  onRestore,
  onMarkRead,
  onRenameSession,
  mutationUnavailableReason,
  organizeUnavailableReason,
  pullRequestResult,
  pullRequestUnavailableReason,
  onVisibleSelectionChange,
  archived,
  compactRows,
  requestAction,
  cancelAction,
}: ThreadSidebarRowProps): React.ReactElement {
  const rowRef = useRef<HTMLLIElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const previewTimerRef = useRef<number | null>(null);
  const pendingCardFocusRef = useRef(false);
  const suppressPreviewOnFocusRef = useRef(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const isDetailsOpen = !isRenaming && !actionsOpen && previewSelectionId === item.selectionId;
  const [detailsPosition, setDetailsPosition] = useState<{ left: number; top: number } | null>(null);
  const navigation = useThreadNavigation();
  const reply = isDetailsOpen ? navigation?.replies.get(item.selectionId) : undefined;
  const detailsId = `thread-details-${item.selectionId}`;
  const metadataId = `thread-row-metadata-${item.selectionId}`;
  const pullRequestStates = pullRequestUnavailableReason === undefined && pullRequestResult?.status === "available"
    ? Array.from(new Set(pullRequestResult.pullRequests.map((pullRequest) => pullRequest.state)))
    : [];
  const unread = navigation?.unread.has(item.selectionId) || (item.isUnread && !item.isSelected);
  const indicatorSlots = Number(unread) + pullRequestStates.length;

  useEffect(() => {
    const node = rowRef.current;
    if (!node || !onVisibleSelectionChange || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      onVisibleSelectionChange(item.selectionId, Boolean(entry?.isIntersecting && entry.intersectionRatio > 0));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      onVisibleSelectionChange(item.selectionId, false);
    };
  }, [item.selectionId, onVisibleSelectionChange]);

  useEffect(() => () => {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
  }, []);

  function beginRename(): void {
    if (!onRenameSession || mutationUnavailableReason) return;
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    pendingCardFocusRef.current = false;
    onPreviewClose(item.selectionId);
    setIsRenaming(true);
  }

  function ownsPreviewTarget(target: EventTarget | null): boolean {
    return target instanceof Node && Boolean(
      rowRef.current?.contains(target) || detailsRef.current?.contains(target),
    );
  }

  function handlePreviewMouseLeave(event: ReactMouseEvent<HTMLElement>): void {
    if (!ownsPreviewTarget(event.relatedTarget)) schedulePreviewClose();
  }

  function schedulePreviewClose(): void {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
    if (isRenaming) return;
    previewTimerRef.current = window.setTimeout(() => onPreviewClose(item.selectionId), 120);
  }

  function keepPreviewOpen(): void {
    if (actionsOpen || isRenaming) return;
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = null;
    onPreviewOpen(item.selectionId);
  }

  function focusFirstPullRequestLink(): void {
    if (pullRequestUnavailableReason !== undefined) {
      pendingCardFocusRef.current = false;
      return;
    }
    const firstLink = detailsRef.current?.querySelector<HTMLAnchorElement>("a[href]");
    if (!firstLink) return;
    pendingCardFocusRef.current = false;
    firstLink.focus();
  }

  useLayoutEffect(() => {
    if (pullRequestUnavailableReason !== undefined) pendingCardFocusRef.current = false;
    if (!isDetailsOpen) return;
    if (pendingCardFocusRef.current) {
      focusFirstPullRequestLink();
      if (pullRequestResult?.status === "unavailable" || (pullRequestResult?.status === "available" && pullRequestResult.pullRequests.length === 0)) {
        pendingCardFocusRef.current = false;
      }
    }
    const updatePosition = (): void => {
      if (!rowRef.current || !detailsRef.current) return;
      const rect = layoutRect(rowRef.current);
      const bounds = layoutRect(detailsRef.current);
      const viewport = layoutViewport();
      const beside = rect.right + 4 + bounds.width <= viewport.width - 8;
      const left = beside ? rect.right + 4 : Math.max(8, viewport.width - bounds.width - 8);
      const anchor = beside ? rect.top : rect.bottom + 4 + bounds.height <= viewport.height - 8
        ? rect.bottom + 4 : rect.top - bounds.height - 4;
      const top = Math.max(8, Math.min(anchor, viewport.height - bounds.height - 8));
      setDetailsPosition(previous => previous?.left === left && previous.top === top ? previous : { left, top });
    };
    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    if (detailsRef.current) observer.observe(detailsRef.current);
    if (rowRef.current) observer.observe(rowRef.current);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const closeOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      const activeElement = document.activeElement;
      const focusIsInDetails = detailsRef.current?.contains(activeElement) ?? false;
      if (!focusIsInDetails && !rowRef.current?.contains(activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      pendingCardFocusRef.current = false;
      suppressPreviewOnFocusRef.current = focusIsInDetails;
      onPreviewClose(item.selectionId);
      rowRefs.get(item.selectionId)?.focus();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isDetailsOpen, item.selectionId, item.title, workspaceLabel, relativeTime, pullRequestResult, pullRequestUnavailableReason, onPreviewClose]);

  const mutationReasonId = mutationUnavailableReason ? `thread-mutation-unavailable-${item.selectionId}` : undefined;
  const organizeReasonId = organizeUnavailableReason ? `thread-organize-unavailable-${item.selectionId}` : undefined;
  const pinAction = item.isPinned ? onUnpin : onPin;
  const PinActionIcon = item.isPinned ? PinOff : Pin;
  const activityAction = item.activityRun?.id ? onSettle ?? onRestore : undefined;
  const ActivityActionIcon = onSettle ? Check : RotateCcw;
  const activityActionLabel = onSettle ? "Settle" : "Move to Done";
  const moreActions = (onRenameSession || chatLinks || sections) && !archived;
  const actionSlots = archived ? Number(Boolean(onUnarchive)) : Number(Boolean(pinAction)) + Number(Boolean(moreActions || onArchive));
  const compact = !activitySection || compactRows;
  const actionGutter = confirming ? 100 : Math.max(actionSlots * 26, indicatorSlots * 20) + (activityAction ? 26 : 0);
  const overlayPosition = compact ? "top-1/2 -translate-y-1/2" : "top-2.5";
  const cloud = item.placement === "hosted";
  const environment = cloud ? item.activityContext?.environmentName : undefined;
  const placementLabel = cloud ? environment || "Cloud" : item.placement === "local" ? localMachineName || "Local" : null;
  const placementTitle = environment ? `Cloud · ${environment}` : placementLabel ?? undefined;
  const PlacementIcon = cloud ? Cloud : Laptop;
  const harness = activitySection && item.activityContext?.harness;
  const harnessName = harness ? activityHarnessName(harness) : undefined;
  const passiveVisibility = confirming ? "invisible" : actionSlots > 0 || activityAction ? "group-hover:opacity-0 group-focus-within:opacity-0" : "";
  const terminalOutcome = activitySection === "done" || activitySection === "settled" ? item.activityRun?.outcome : undefined;
  const outcome = terminalOutcome ?? (item.activityRun?.needsInput ? "needs_input" : item.displayStatus);
  // Opening a failed turn clears the notification, never the underlying result.
  const datedFailure = outcome === "failed" && (item.activityRun?.outcome === "failed" || item.activityRun?.isTerminal);
  const status = datedFailure && (!item.isUnread || item.isSelected) ? "idle" : outcome;
  const projectRow = !activitySection && !archived;
  const visual = STATUS_VISUALS[status];
  const StatusGlyph = status === "running" ? LoaderCircle : visual?.icon;
  const childCompletion = branch?.kind === "child" && status === "completed" && item.isUnread && !item.isSelected;
  const showGlyph = (childCompletion || (projectRow && status !== "completed")) && Boolean(StatusGlyph);
  const layout = projectRow ? "min-h-11 items-center rounded-xl" : compact
    ? "min-h-10 items-center gap-2 rounded-lg py-1.5" : "flex-col gap-1 rounded-lg py-3";
  const nested = branch?.kind === "child" || branch?.kind === "activity-parent";
  const indent = nested ? (activitySection ? "pl-9" : "pl-14") : pinnedGroup ? "pl-0" : showWorkspaceLabel ? "pl-2" : projectRow ? "pl-11" : "pl-8";
  const appearance = item.isSelected
    ? projectRow ? "bg-white/[0.09] text-zinc-50" : "bg-zinc-800/55 text-zinc-100"
    : "text-zinc-300 hover:bg-zinc-800/35 hover:text-zinc-100";
  const accessibleStatus = status === "waiting_for_approval" ? "awaiting approval"
    : status === "needs_input" ? "awaiting your answer"
    : status === "paused" ? "paused"
    : status === "failed" ? "failed"
    : "";

  if (isRenaming && onRenameSession) {
    return <li ref={rowRef} className={`flex min-h-11 min-w-0 items-center pr-1 ${indent}`}>
      <InlineThreadTitle sidebar title={item.title} save={title => onRenameSession(item.selectionId, title)}
        finish={restoreFocus => {
          setIsRenaming(false);
          if (restoreFocus) requestAnimationFrame(() => {
            suppressPreviewOnFocusRef.current = true;
            rowRefs.get(item.selectionId)?.focus({ preventScroll: true });
          });
        }} />
    </li>;
  }

  return (
    <li
      ref={rowRef}
      className={actionsOpen ? "group relative rounded-xl bg-white/10" : "group relative"}
      onMouseEnter={keepPreviewOpen}
      onMouseLeave={handlePreviewMouseLeave}
      onFocusCapture={() => {
        if (suppressPreviewOnFocusRef.current) {
          suppressPreviewOnFocusRef.current = false;
          return;
        }
        keepPreviewOpen();
      }}
      onBlurCapture={(event) => {
        if (!ownsPreviewTarget(event.relatedTarget)) schedulePreviewClose();
      }}
    >
      {branch?.kind === "parent" && <button
        type="button"
        className="absolute left-3 top-1/2 z-10 grid size-7 -translate-y-1/2 place-items-center rounded-md text-zinc-400 hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-2"
        aria-expanded={branch.expanded}
        aria-label={`${branch.expanded ? "Hide" : "Show"} ${branch.count} child ${branch.count === 1 ? "chat" : "chats"} under ${item.title}`}
        onClick={() => onToggleChat?.(item.selectionId)}
      >
        <ChevronDown size={15} aria-hidden className={branch.expanded ? undefined : "-rotate-90"} />
      </button>}
      {nested && <span aria-hidden className={`pointer-events-none absolute top-0 h-full ${activitySection ? "left-[0.9375rem] w-4" : "left-[1.625rem] w-5"}`}>
        <span className="absolute -top-0.5 right-0 bottom-1/2 left-0 rounded-bl-md border-b border-l border-white/15" />
        {!branch.last && <span className="absolute top-1/2 bottom-0 left-0 border-l border-white/15" />}
      </span>}
      {organizeReasonId ? <span id={organizeReasonId} className="sr-only">{organizeUnavailableReason}</span> : null}
      {mutationReasonId ? <span id={mutationReasonId} className="sr-only">{mutationUnavailableReason}</span> : null}
      <button
        type="button"
        ref={(element) => {
          if (element) rowRefs.set(item.selectionId, element);
          else rowRefs.delete(item.selectionId);
        }}
        data-testid={`thread-${item.selectionId}`}
        data-sidebar-chat={!archived && !activitySection && !organizeUnavailableReason && !confirming ? item.selectionId : undefined}
        data-sidebar-title={item.title}
        aria-keyshortcuts={!archived && !activitySection && !organizeUnavailableReason ? "Alt+Space" : undefined}
        data-thread-id={item.threadId ?? undefined}
        data-unread={unread ? "true" : "false"}
        id={`thread-${item.selectionId}`}
        role="option"
        aria-selected={item.isSelected}
        aria-describedby={[metadataId, isDetailsOpen ? detailsId : undefined, mutationReasonId].filter(Boolean).join(" ")}
        aria-label={`${item.title}${accessibleStatus ? `, ${accessibleStatus}` : ""}${unread ? ", unread activity" : ""}`}
        tabIndex={focusedIndex === index ? 0 : -1}
        onFocus={() => onFocus(index)}
        onKeyDown={(event) => {
          if (event.key === "F2" && onRenameSession && !mutationUnavailableReason) {
            event.preventDefault();
            event.stopPropagation();
            beginRename();
            return;
          }
          if (event.key === "ArrowRight" && pullRequestUnavailableReason === undefined && (pullRequestResult === undefined || (pullRequestResult.status === "available" && pullRequestResult.pullRequests.length > 0))) {
            event.preventDefault();
            event.stopPropagation();
            pendingCardFocusRef.current = true;
            if (isDetailsOpen) focusFirstPullRequestLink();
            else keepPreviewOpen();
            return;
          }
          onKeyDown(event, index, item);
        }}
        onClick={() => onSelect(item.selectionId)}
        className={`relative flex w-full pr-2 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500 ${layout} ${indent} ${appearance}`}
      >
        {!compact && (
          <span className="flex w-full min-w-0 items-center gap-1.5 text-[length:var(--lc-text-meta)] leading-5 text-zinc-400">
            <ActivityProjectMark label={workspaceLabel} />
            <span className="min-w-0 flex-1 truncate">{workspaceLabel}</span>
            <span style={{ minWidth: actionGutter, paddingRight: indicatorSlots * 20 }}
              className={`shrink-0 text-right tabular-nums transition-opacity ${passiveVisibility}`}>{relativeTime}</span>
          </span>
        )}
        {compact && activitySection && placementLabel && (
          <span title={placementTitle}><PlacementIcon size={14} aria-hidden /></span>
        )}
        {projectRow && branch?.kind === "child" && <span className="mr-2 shrink-0 text-zinc-400" title={placementTitle}>
          <PlacementIcon size={14} aria-hidden />
        </span>}
        {pinnedGroup && <span className="grid w-11 shrink-0 place-items-center"><MessageCircle size={17} aria-hidden /></span>}
        <span className={`lc-thread-title truncate text-[length:var(--lc-text-body)] font-normal leading-6 ${compact ? "min-w-0 flex-1" : "w-full"}`}>
          {item.title}
        </span>
        <span id={metadataId} className={compact ? "sr-only" : "flex w-full min-w-0 items-center gap-1.5 text-[length:var(--lc-text-meta)] leading-5 text-zinc-400"}>
          {branch?.kind === "child" && <span className="sr-only">Child of {branch.parentTitle}</span>}
          {showWorkspaceLabel && <span className="sr-only">{workspaceLabel}</span>}
          {!compact && placementLabel && <PlacementIcon size={14} className="shrink-0" aria-hidden />}
          {environment && <span className="sr-only">Cloud</span>}
          <span title={placementTitle} className="min-w-0 flex-1 truncate">{placementLabel}</span>
          {harnessName && <span className="sr-only">{harnessName}</span>}
          {status !== "completed" && <StatusIndicator status={status} activity={Boolean(activitySection)} />}
          {!compact && harness && <ActivityHarnessMark harness={harness} />}
          {compact && <span>{relativeTime}</span>}
        </span>
        {compact && harness && <ActivityHarnessMark harness={harness} />}
        {projectRow ? (
          <span aria-hidden className={confirming ? "w-32 shrink-0" : actionSlots ? "shrink-0 group-hover:min-w-16 group-focus-within:min-w-16" : "shrink-0"}
            style={confirming ? undefined : { width: (indicatorSlots + Number(showGlyph && !childCompletion)) * 20 }} />
        ) : compact ? (
          <span
            aria-hidden="true"
            style={{ minWidth: actionGutter, paddingRight: indicatorSlots * 20 }}
            className={`flex shrink-0 items-center justify-end gap-1 text-[length:var(--lc-text-meta)] tabular-nums text-zinc-400 transition-opacity ${passiveVisibility}`}
          >
            {status !== "completed" ? <StatusIndicator status={status} activity={Boolean(activitySection)} /> : null}
            {relativeTime}
          </span>
        ) : null}
        <div
          className={`absolute ${compact ? overlayPosition : "top-3.5"} flex items-center justify-end gap-1 transition-opacity right-2 ${passiveVisibility}`}
        >
            {showGlyph && StatusGlyph && <span title={visual?.label} aria-hidden>
              <StatusGlyph ref={status === "running" ? syncRunningGlyph : undefined} size={15} className={status === "running" ? "animate-spin text-zinc-300 motion-reduce:animate-none" : visual?.className} />
            </span>}
            {unread && !datedFailure && !childCompletion ? (
              <span className="inline-flex size-4 items-center justify-center" aria-label="Unread activity" title="Unread activity">
                <span className="size-2 rounded-full bg-sky-400" />
              </span>
            ) : null}
            {pullRequestUnavailableReason === undefined && pullRequestResult?.status === "available" ? (
              pullRequestStates.map((state) => (
                <PullRequestMark key={state} state={state} />
              ))
            ) : null}
        </div>
      </button>

      {!confirming && actionSlots > 0 ? (
        <div className={`absolute ${overlayPosition} flex items-center gap-0.5 ${actionsOpen ? "opacity-100" : "opacity-0"} transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${activityAction ? "right-7" : "right-1"}`}>
          {!archived && pinAction ? (
            <button
              type="button"
              aria-label={`${item.isPinned ? "Unpin" : "Pin"} ${item.title}`}
              title={organizeUnavailableReason ?? `${item.isPinned ? "Unpin" : "Pin"} ${item.title}`}
              disabled={Boolean(organizeUnavailableReason)}
              aria-describedby={organizeReasonId}
              onClick={() => { if (item.isPinned) requestAction("unpin", item.selectionId); else void pinAction(item.selectionId); }}
              className="grid size-6 place-items-center rounded p-1 text-zinc-500 transition hover:bg-zinc-700/70 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
            >
              <PinActionIcon size={14} aria-hidden="true" />
            </button>
          ) : null}
          {moreActions ? (
            <ThreadActionsMenu sidebar title={item.title} onStartRename={beginRename} onToggle={open => {
              setActionsOpen(open);
              if (open) onPreviewClose(item.selectionId);
            }} actions={{
              id: item.selectionId, platform: chatLinks ? "web" : "desktop", pinned: item.isPinned, sections,
              unavailable: mutationUnavailableReason, organizeUnavailable: organizeUnavailableReason, link: chatLinks?.get(item.selectionId),
              markRead: item.isUnread && !item.isSelected && onMarkRead ? () => onMarkRead(item.selectionId) : undefined,
              rename: onRenameSession ? title => onRenameSession(item.selectionId, title) : undefined,
              togglePin: pinAction ? () => pinAction(item.selectionId) : undefined,
              archive: onArchive ? () => onArchive(item.selectionId) : undefined,
            }} />
          ) : archived && onUnarchive ? (
            <button
              type="button"
              data-testid="task-archive-action"
              aria-label={`Unarchive ${item.title}`}
              title={organizeUnavailableReason}
              disabled={Boolean(organizeUnavailableReason)}
              aria-describedby={organizeReasonId}
              onClick={() => { void onUnarchive(item.selectionId); }}
              className="grid size-6 place-items-center rounded p-1 text-zinc-500 transition hover:bg-zinc-700/70 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
            >
              <ArchiveRestore size={14} aria-hidden="true" />
            </button>
          ) : !confirming && onArchive ? (
            <button
              type="button"
              data-testid="task-archive-action"
              aria-label={`Archive ${item.title}`}
              title={organizeUnavailableReason ?? `Archive ${item.title}`}
              disabled={Boolean(organizeUnavailableReason)}
              aria-describedby={organizeReasonId}
              onClick={() => requestAction("archive", item.selectionId)}
              className="grid size-6 place-items-center rounded p-1 text-zinc-500 transition hover:bg-zinc-700/70 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
            >
              <Archive size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {!confirming && activityAction ? (
        <button
          type="button"
          aria-label={`${activityActionLabel} ${item.title}`}
          title={organizeUnavailableReason ?? activityActionLabel}
          disabled={Boolean(organizeUnavailableReason) || activityReviewInProgress}
          aria-busy={activityReviewPending}
          aria-describedby={organizeReasonId}
          onClick={() => activityAction(item)}
          className={`absolute right-1 ${overlayPosition} grid size-6 place-items-center rounded text-zinc-400 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-zinc-700/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500 disabled:cursor-wait`}
        >
          <ActivityActionIcon size={14} aria-hidden="true" />
        </button>
      ) : null}

      {confirming ? (
        <div className={`absolute right-2 ${overlayPosition} flex items-center gap-1`}>
          <button
            type="button"
            aria-label={`Cancel ${confirming} for ${item.title}`}
            onClick={(event) => { event.stopPropagation(); cancelAction(); }}
            className="rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="button"
            aria-label={`Confirm ${confirming} for ${item.title}`}
            title={organizeUnavailableReason}
            disabled={Boolean(organizeUnavailableReason)}
            aria-describedby={organizeReasonId}
            onClick={(event) => {
              event.stopPropagation();
              cancelAction();
              if (confirming === "archive") void onArchive?.(item.selectionId);
              else if (item.isPinned) void onUnpin?.(item.selectionId);
            }}
            className="rounded border border-red-700/70 bg-red-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-red-300 transition-colors hover:bg-red-900/40"
          >
            Confirm
          </button>
        </div>
      ) : null}

      {isDetailsOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={detailsRef}
              id={detailsId}
              role="dialog"
              aria-label={`${item.title} details`}
              tabIndex={-1}
              className="group/details fixed z-[120] max-h-[calc(100dvh-16px)] w-[360px] max-w-[calc(100vw-16px)] overflow-y-auto ui-surface-popover p-4 outline-none"
              onMouseEnter={keepPreviewOpen}
              onMouseLeave={handlePreviewMouseLeave}
              onFocusCapture={keepPreviewOpen}
              onBlurCapture={(event) => {
                if (!ownsPreviewTarget(event.relatedTarget)) schedulePreviewClose();
              }}
              style={detailsPosition ?? { left: 0, top: 0, visibility: "hidden" }}
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <span dir="auto" className="min-w-0 break-words font-medium text-zinc-100">{item.title}</span>
                <div className="flex shrink-0 items-center gap-1">
                  {onRenameSession ? (
                    <button
                      type="button"
                      aria-label={`Rename ${item.title}`}
                      title={mutationUnavailableReason ?? `Rename ${item.title}`}
                      disabled={Boolean(mutationUnavailableReason)}
                      aria-describedby={mutationReasonId}
                      onClick={beginRename}
                      className="rounded p-1 text-zinc-400 opacity-0 transition-opacity hover:bg-white/10 hover:text-zinc-100 group-hover/details:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500"
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                  {unread && <span className="size-2 rounded-full bg-sky-500" aria-label="Unread" />}
                </div>
              </div>
              <p dir="auto" className="mt-2 line-clamp-2 break-words text-sm leading-6 text-zinc-400">
                {reply ?? [STATUS_VISUALS[outcome]?.label ?? "Last updated", relativeTime].join(" · ")}
              </p>
              <div className="-mx-4 mt-3 space-y-2.5 border-t ui-muted-divider px-4 pt-3 text-sm text-zinc-400">
                <div className="flex min-w-0 items-center gap-2">
                  <Folder size={16} aria-hidden className="shrink-0" />
                  <span className="min-w-0 break-words">{workspaceLabel}</span>
                </div>
                {placementLabel && <div className="flex items-center gap-2">
                  <PlacementIcon size={16} aria-hidden className="shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{placementTitle}</span>
                  {harnessName && <span className="shrink-0">{harnessName}</span>}
                </div>}
              </div>
              {pullRequestUnavailableReason !== undefined ? null : pullRequestResult?.status === "available" && pullRequestResult.pullRequests.length > 0 ? (
                <div className="-mx-1 mt-2 space-y-1">
                  {pullRequestResult.pullRequests.map((pullRequest) => (
                    <a key={`${pullRequest.url}`} href={pullRequest.url} target="_blank" rel="noreferrer" title={`#${pullRequest.number} · ${pullRequest.title}`}
                      className="flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-[length:var(--lc-text-body)] text-zinc-300 hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-zinc-500">
                      <PullRequestMark state={pullRequest.state} />
                      <span className="line-clamp-2 break-words">{pullRequest.title}</span>
                      <span className="sr-only">#{pullRequest.number}{pullRequest.draft ? " Draft" : ""}</span>
                    </a>
                  ))}
                </div>
              ) : pullRequestResult === undefined ? (
                <p role="status" className="mt-3 border-t border-zinc-800 pt-2 text-xs text-zinc-500">Checking pull request status…</p>
              ) : pullRequestResult.status === "unavailable" ? (
                <p className="mt-3 border-t border-zinc-800 pt-2 text-xs text-zinc-500">Pull request status unavailable</p>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </li>
  );
}
