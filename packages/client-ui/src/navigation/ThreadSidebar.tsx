import { useAppAccount } from "../account/AccountProvider.js";
import { AccountMenu } from "../account/AccountMenu.js";
import type { SettingsSection } from "../settings/settingsCatalog.js";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, FolderPlus, ListFilter, MoreHorizontal, Search, Settings, SquarePen, X } from "lucide-react";
import type { HostedSessionPullRequestsResponse, ThreadSidebarDisplayStatus, ThreadSidebarItem, ThreadSidebarReadModel } from "@legioncode/sdk";
import { ThreadSidebarSectionHeader } from "./ThreadSidebarSectionHeader.js";
import { ThreadSidebarGroup, type ThreadSidebarEntry, type ThreadSidebarGroupProps } from "./ThreadSidebarGroup.js";
import { useThreadSidebarActivity, type SidebarActivitySection } from "./useThreadSidebarActivity.js";
import { useThreadSidebarHistory } from "./useThreadSidebarHistory.js";
import { ThreadAlerts } from "./ThreadAlerts.js";
import { orderSidebarProjects } from "./sidebarOrder.js";
import { useDevicePreferences } from "../settings/devicePreferences.js";
import { useSidebarView } from "./sidebarViewPreference.js";
import { WorkspaceSidebarToggle } from "../workspace/WorkspaceSidebarToggle.js";

type WorkspaceSelectionId = string;
type StatusFilter = ThreadSidebarDisplayStatus | "all";

const FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All tasks" },
  { value: "waiting_for_approval", label: "Awaiting approval" },
  { value: "running", label: "Running" },
  { value: "paused", label: "Paused" },
  { value: "failed", label: "Failed" },
  { value: "completed", label: "Completed" },
  { value: "idle", label: "Idle" },
];

const LOAD_MORE_ROWS = 10;
const ACTIVITY_SECTIONS = [
  { value: "working", label: "Working", empty: "No chats working right now" },
  { value: "done", label: "Done", empty: "No finished chats to review" },
  { value: "settled", label: "Settled", empty: "No settled chats yet" },
] as const;

type ActivityExpansion = Partial<Record<SidebarActivitySection, boolean>>;

export interface ThreadSidebarProps {
  platform?: "web" | "desktop";
  model: ThreadSidebarReadModel;
  localMachineName?: string;
  /** Review the latest terminal turn for the selected chat. */
  onActivityReview?: (selectionId: string, terminalTurnId: string, settled: boolean) => Promise<void>;
  /** Controlled frame visibility; hidden navigation must not own body portals. */
  visible?: boolean;
  /** Present this host-owned projectless group as a separate Recents section. */
  recentWorkspaceSelectionId?: WorkspaceSelectionId;
  /** Use the shared collapsible Projects section even without projectless chats. */
  collapsibleProjects?: boolean;
  /** Keep known project metadata visible while its thread list is unavailable. */
  retainWorkspaceGroups?: boolean;
  onSelect: (selectionId: string) => void;
  onCreate?: (workspaceSelectionId?: WorkspaceSelectionId) => void;
  onAddWorkspace?: () => void;
  onRenameWorkspace?: (workspaceSelectionId: WorkspaceSelectionId, newLabel: string) => void | Promise<void>;
  onRemoveWorkspace?: (workspaceSelectionId: WorkspaceSelectionId) => void | Promise<void>;
  canManageWorkspace?: (workspaceSelectionId: WorkspaceSelectionId) => boolean;
  onPin?: (selectionId: string) => void | Promise<void>;
  onUnpin?: (selectionId: string) => void | Promise<void>;
  onArchive?: (selectionId: string) => void | Promise<void>;
  onUnarchive?: (selectionId: string) => void | Promise<void>;
  onRenameSession?: (selectionId: string, title: string) => Promise<void>;
  /** Optional host scope gate. Opening a row remains available for access recovery. */
  threadMutationUnavailableReason?: (selectionId: string) => string | undefined;
  pullRequestsBySessionId?: ReadonlyMap<string, HostedSessionPullRequestsResponse>;
  /** Explicitly unavailable host reader; omitted preserves asynchronous lookup behavior. */
  pullRequestUnavailableReason?: string;
  onVisibleSelectionChange?: (selectionId: string, visible: boolean) => void;
  onPreviewSelectionChange?: (selectionId: string | null) => void;
  onClose?: () => void;
  onOpenSettings?: (section?: SettingsSection) => void;
  mutationError?: string | null;
  brand?: ReactNode;
  footer?: ReactNode;
  width?: number;
}

export function ThreadSidebar({
  platform = "desktop",
  model,
  localMachineName,
  onActivityReview,
  visible = true,
  recentWorkspaceSelectionId,
  collapsibleProjects = Boolean(recentWorkspaceSelectionId),
  retainWorkspaceGroups = false,
  onSelect,
  onCreate,
  onAddWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
  canManageWorkspace,
  onPin,
  onUnpin,
  onArchive,
  onUnarchive,
  onRenameSession,
  threadMutationUnavailableReason,
  pullRequestsBySessionId,
  pullRequestUnavailableReason,
  onVisibleSelectionChange,
  onPreviewSelectionChange,
  onClose,
  onOpenSettings,
  mutationError,
  brand = (
    <div className="truncate font-semibold tracking-tight">
      <span className="text-zinc-100">Legion</span>
      <span className="text-zinc-500">Code</span>
    </div>
  ),
  footer,
  width = 280,
}: ThreadSidebarProps): React.ReactElement {
  const [query, setQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);
  const { groupSize, projectOrder, chatOrder, compactRows, confirmArchive, confirmUnpin } = useDevicePreferences();
  const initialRows = Number(groupSize);
  const [pendingAction, setPendingAction] = useState<ThreadSidebarGroupProps["pendingAction"]>(null);
  const [previewSelectionId, setPreviewSelectionId] = useState<string | null>(null);
  const [isPinnedOpen, setIsPinnedOpen] = useState(true);
  const [isProjectsOpen, setIsProjectsOpen] = useState(true);
  const [isArchivedOpen, setIsArchivedOpen] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleCounts, setVisibleCounts] = useState<Readonly<Record<string, number>>>({});
  const [focusedIndex, setFocusedIndex] = useState(0);
  const isActivity = useSidebarView() === "activity";
  const activity = useThreadSidebarActivity(model, onActivityReview, isActivity);
  const history = useThreadSidebarHistory(model, onSelect);
  const activityId = useId();
  const activitySectionRefs = useRef(new Map<SidebarActivitySection, HTMLButtonElement>());
  const [activityExpansion, setActivityExpansion] = useState<ActivityExpansion>({});
  const [searchExpansion, setSearchExpansion] = useState<ActivityExpansion>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const activityReady = model.status === "ready" || model.status === "empty";
  const visiblePreviewSelectionId = visible ? previewSelectionId : null;

  useEffect(() => {
    if (visible || previewSelectionId === null) return;
    setPreviewSelectionId(null);
    onPreviewSelectionChange?.(null);
  }, [visible, previewSelectionId, onPreviewSelectionChange]);

  useEffect(() => {
    if (isSearchOpen) searchInputRef.current?.focus();
  }, [isSearchOpen]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent): void {
      if (filterMenuRef.current && !filterMenuRef.current.contains(event.target as Node)) {
        setIsFilterMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => setVisibleCounts({}), [initialRows]);

  const projects = useMemo(
    () => isActivity ? [] : orderSidebarProjects(model, projectOrder, chatOrder),
    [model, projectOrder, chatOrder, isActivity],
  );
  const groups = useMemo(
    () => projects
      .map((group) => {
        const label = group.workspaceSelectionId === recentWorkspaceSelectionId ? "Recents" : group.label;
        const workspaceMatches = Boolean(
          normalizedQuery && label?.toLocaleLowerCase().includes(normalizedQuery),
        );
        return {
          workspaceId: group.workspaceId,
          workspaceSelectionId: group.workspaceSelectionId,
          label,
          placement: group.placement,
          threads: statusFilter === "all" && (!normalizedQuery || workspaceMatches)
            ? group.threads : group.threads.filter((thread) =>
            matches(thread, workspaceMatches ? "" : normalizedQuery, statusFilter),
          ),
        };
      })
      .filter((group) =>
        group.workspaceSelectionId === recentWorkspaceSelectionId ||
        !normalizedQuery ||
        group.label?.toLocaleLowerCase().includes(normalizedQuery) ||
        group.threads.length > 0,
      ),
    [projects, normalizedQuery, statusFilter, recentWorkspaceSelectionId],
  );
  const unfiltered = !normalizedQuery && statusFilter === "all";
  const pinned = isActivity ? [] : unfiltered ? model.pinned : model.pinned.filter((thread) =>
    matches(thread, normalizedQuery, statusFilter) ||
    Boolean(
      normalizedQuery &&
      thread.workspaceLabel?.toLocaleLowerCase().includes(normalizedQuery) &&
      matches(thread, "", statusFilter),
    ),
  );
  const archived = isActivity || model.status !== "ready" ? [] : unfiltered
    ? model.archived : model.archived.filter((thread) => matches(thread, normalizedQuery, statusFilter));
  const visiblePinned = isPinnedOpen ? visibleItems(pinned, visibleCounts["\0pinned"] ?? initialRows) : [];
  const orderedGroups = collapsibleProjects
    ? [...groups.filter((group) => group.workspaceSelectionId !== recentWorkspaceSelectionId && isProjectsOpen),
      ...groups.filter((group) => group.workspaceSelectionId === recentWorkspaceSelectionId)]
    : groups;
  const visibleGroups = orderedGroups.map((group) => ({
    ...group,
    visibleThreads: visibleItems(group.threads, visibleCounts[group.workspaceSelectionId] ?? initialRows),
  }));
  const visibleArchived = visibleItems(archived, visibleCounts["\0archived"] ?? initialRows);
  const expansion = normalizedQuery ? searchExpansion : activityExpansion;
  let nextActivityIndex = 0;
  const activitySections = ACTIVITY_SECTIONS.map((section) => {
    const items = !normalizedQuery ? activity.groups[section.value] : activity.groups[section.value].filter((item) =>
      item.title.toLocaleLowerCase().includes(normalizedQuery) ||
      item.workspaceLabel?.toLocaleLowerCase().includes(normalizedQuery),
    );
    const expanded = expansion[section.value] ??
      (items.length > 0 && (Boolean(normalizedQuery) || section.value !== "settled"));
    const listKey = `\0activity:${section.value}`;
    const visibleEntries = expanded
      ? visibleItems(items, visibleCounts[listKey] ?? initialRows)
          .map((item) => ({ item, workspaceLabel: item.workspaceLabel ?? "No project" }))
      : [];
    const startIndex = nextActivityIndex;
    nextActivityIndex += visibleEntries.length;
    return { ...section, items, expanded, listKey, visibleEntries, startIndex };
  }).filter((section) => section.value === "settled" || section.items.length > 0);
  const entries: ThreadSidebarEntry[] = isActivity ? activitySections.flatMap((section) => section.visibleEntries) : [
    ...visiblePinned.map((item) => ({
      item,
      workspaceLabel: item.workspaceLabel ?? "Unknown workspace",
    })),
    ...visibleGroups.flatMap((group) => collapsedWorkspaces.has(group.workspaceSelectionId)
      ? []
      : group.visibleThreads.map((item) => ({ item, workspaceLabel: group.label ?? "Unknown workspace" }))),
    ...(isArchivedOpen
      ? visibleArchived.map((item) => ({ item, workspaceLabel: item.workspaceLabel ?? "Unknown workspace" }))
      : []),
  ];
  const activeIndex = entries.length === 0 ? 0 : Math.min(focusedIndex, entries.length - 1);
  const hasNoMatches = collapsibleProjects
    ? pinned.length === 0 && groups.every((group) => group.threads.length === 0) && archived.length === 0 && Boolean(normalizedQuery || statusFilter !== "all")
    : entries.length === 0 && pinned.length === 0 && archived.length === 0;

  function resetListInteractions(): void {
    setFocusedIndex(0);
    setPendingAction(null);
    if (previewSelectionId !== null) {
      setPreviewSelectionId(null);
      onPreviewSelectionChange?.(null);
    }
  }

  function closeSearch(): void {
    setIsSearchOpen(false);
    setQuery("");
    setSearchExpansion({});
    setFocusedIndex(0);
    searchButtonRef.current?.focus();
  }

  function closePreview(selectionId: string): void {
    setPreviewSelectionId((current) => current === selectionId ? null : current);
    if (previewSelectionId === selectionId) onPreviewSelectionChange?.(null);
  }

  function openPreview(selectionId: string): void {
    if (!visible) return;
    setPreviewSelectionId(selectionId);
    onPreviewSelectionChange?.(selectionId);
  }

  function focusAt(index: number): void {
    if (entries.length === 0) return;
    const nextIndex = (index + entries.length) % entries.length;
    setFocusedIndex(nextIndex);
    rowRefs.current.get(entries[nextIndex]!.item.selectionId)?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number, item: ThreadSidebarItem): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusAt(index + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      history.select(item.selectionId);
    }
  }

  const groupInteractions = {
    focusedIndex: activeIndex,
    rowRefs: rowRefs.current,
    pendingAction,
    compactRows,
    localMachineName,
    requestAction: (action, selectionId) => {
      if (action === "archive" ? confirmArchive : confirmUnpin) {
        setPendingAction({ action, selectionId });
      } else {
        void (action === "archive" ? onArchive : onUnpin)?.(selectionId);
      }
    },
    onFocus: setFocusedIndex,
    onKeyDown: handleKeyDown,
    onSelect: history.select,
    previewSelectionId: visiblePreviewSelectionId,
    onPreviewOpen: openPreview,
    onPreviewClose: closePreview,
    pullRequestsBySessionId,
    pullRequestUnavailableReason,
    onRenameSession,
    threadMutationUnavailableReason,
    onVisibleSelectionChange,
    cancelAction: () => setPendingAction(null),
  } satisfies Partial<ThreadSidebarGroupProps>;
  const activeDescendant = entries[activeIndex] ? `thread-${entries[activeIndex].item.selectionId}` : undefined;

  const searchButton = (
    <button
      ref={searchButtonRef}
      type="button"
      aria-expanded={isSearchOpen}
      onClick={() => isSearchOpen ? closeSearch() : setIsSearchOpen(true)}
      aria-label="Search"
      title="Search"
      className="grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
    >
      <Search size={18} aria-hidden="true" />
    </button>
  );
  const sidebarToggle = onClose ? (
    <WorkspaceSidebarToggle side="left" expanded label="Close sidebar" onClick={onClose} />
  ) : null;

  const desktopHeader = platform === "desktop" && !isActivity;
  const FilterIcon = desktopHeader ? ListFilter : MoreHorizontal;
  const statusMenu = (
    <div className="relative" ref={filterMenuRef}>
      <button type="button" aria-label="Filter tasks" title="Filter tasks" aria-haspopup="menu" aria-expanded={isFilterMenuOpen} onClick={() => setIsFilterMenuOpen((open) => !open)} className="grid size-9 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100">
        <FilterIcon size={desktopHeader ? 18 : 15} aria-hidden="true" className={statusFilter !== "all" ? "text-emerald-300" : undefined} />
      </button>
      {isFilterMenuOpen ? (
        <div role="menu" className="ui-surface-popover absolute right-0 top-full z-30 w-48 p-2">
          <div className="px-2 pb-1 pt-1 text-sm text-zinc-500">Show tasks</div>
          {FILTER_OPTIONS.map((option) => (
            <button key={option.value} type="button" role="menuitemradio" aria-checked={statusFilter === option.value} onClick={() => { setStatusFilter(option.value); setIsFilterMenuOpen(false); setFocusedIndex(0); }} className="flex min-h-9 w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm text-zinc-200 transition-colors hover:bg-zinc-800">
              <span>{option.label}</span>{statusFilter === option.value ? <Check size={14} className="text-zinc-300" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  const projectActions = (
    <>
      {onAddWorkspace ? (
        <button type="button" aria-label="Add project" title="Add project" onClick={onAddWorkspace} className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800/60 hover:text-zinc-200">
          <FolderPlus size={14} aria-hidden="true" />
        </button>
      ) : null}
      {!desktopHeader && statusMenu}
    </>
  );

  return (
    <aside className="lc-thread-sidebar overflow-hidden" style={{ width, background: platform === "desktop" ? "var(--lc-color-surface-elevated)" : "var(--lc-color-background)" }} aria-label="Workspace navigation">
      <ThreadAlerts model={model} onSelect={history.select} />
      {platform === "desktop" && (
        <div className="flex h-12 shrink-0 items-center justify-between px-4">
          {sidebarToggle}
          <div className="ml-auto flex shrink-0 items-center gap-2" role="group" aria-label="Chat history">
            <button
              type="button"
              onClick={history.back}
              disabled={!history.back}
              aria-label="Go back"
              title="Go back"
              className="grid size-8 place-items-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-100 disabled:text-zinc-700 disabled:hover:bg-transparent"
            >
              <ArrowLeft size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={history.forward}
              disabled={!history.forward}
              aria-label="Go forward"
              title="Go forward"
              className="grid size-8 place-items-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-100 disabled:text-zinc-700 disabled:hover:bg-transparent"
            >
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <div className="flex h-16 shrink-0 items-center gap-2 px-4">
        <div className={platform === "desktop" ? "min-w-0 flex-1 text-[1.6rem]" : "min-w-0 flex-1 text-[1.4rem]"}>{brand}</div>
        {desktopHeader && statusMenu}
        {searchButton}
        {platform === "web" && sidebarToggle}
      </div>

      <div data-testid="sidebar-utility" className={isActivity ? "shrink-0 px-4 pb-3 pt-3" : "shrink-0 px-3 pb-2 pt-1"}>
        <div className="space-y-1">
          {onCreate ? (
            <button
              type="button"
              onClick={() => onCreate()}
              className={`grid w-full items-center rounded-lg text-left text-[length:var(--lc-text-body)] font-normal transition-colors hover:bg-zinc-800/65 hover:text-white ${isActivity ? "h-9 grid-cols-[2rem_minmax(0,1fr)] text-zinc-100" : "h-11 grid-cols-[2.75rem_minmax(0,1fr)] text-zinc-300"}`}
            >
              <span className="flex items-center justify-center"><SquarePen size={isActivity ? 16 : 17} aria-hidden="true" /></span>
              <span>New chat</span>
            </button>
          ) : null}
          {isSearchOpen ? (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-600" size={15} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  if (event.target.value.trim()) setIsPinnedOpen(true);
                  setSearchExpansion({});
                  setFocusedIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") closeSearch();
                }}
                placeholder="Search tasks and projects"
                className="ui-input h-9 w-full rounded-lg pl-9 pr-9 text-sm text-zinc-300"
                aria-label="Search tasks"
              />
              <button
                type="button"
                onClick={closeSearch}
                aria-label="Close search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-zinc-600 transition hover:bg-zinc-800 hover:text-zinc-300"
              ><X size={14} aria-hidden="true" /></button>
            </div>
          ) : null}
        </div>
      </div>

      <nav className={isActivity ? "sidebar-scroll-region flex-1 overflow-y-auto px-4 pb-3 pt-3" : "sidebar-scroll-region flex-1 overflow-y-auto px-3 pb-3 pt-2"} aria-label="Threads">
        {model.status === "loading" ? <p className="px-2 py-3 text-xs text-zinc-500" role="status">Loading threads…</p> : null}
        {model.status === "error" ? <p className="px-2 py-3 text-xs text-red-300" role="alert">{model.error || "Could not load threads."}</p> : null}
        {isActivity ? (
          <div aria-label="Chat activity" className="flex min-h-full flex-col gap-2">
            {activitySections.map((section) => {
              const headerId = `${activityId}-${section.value}`;
              const contentId = `${headerId}-chats`;
              const containsFocus = activeIndex >= section.startIndex &&
                activeIndex < section.startIndex + section.visibleEntries.length;
              return (
                <section
                  key={section.value}
                  aria-labelledby={headerId}
                  className={section.value === "settled" && !normalizedQuery ? "mt-auto pt-2" : undefined}
                >
                  <h2>
                    <button
                      ref={(element) => {
                        if (element) activitySectionRefs.current.set(section.value, element);
                        else activitySectionRefs.current.delete(section.value);
                      }}
                      id={headerId}
                      type="button"
                      aria-expanded={section.expanded}
                      aria-controls={contentId}
                      onClick={() => {
                        const setExpansion = normalizedQuery ? setSearchExpansion : setActivityExpansion;
                        setExpansion((current) => ({ ...current, [section.value]: !section.expanded }));
                        resetListInteractions();
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "ArrowDown" && section.visibleEntries.length > 0) {
                          event.preventDefault();
                          focusAt(section.startIndex);
                        }
                      }}
                      className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[length:var(--lc-text-meta)] font-normal text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-500"
                    >
                      <span className="flex-1 truncate">{section.label}</span>
                      <span className="text-[length:var(--lc-text-meta)] tabular-nums text-zinc-400">{section.items.length}</span>
                      <ChevronDown size={14} aria-hidden="true" className={section.expanded ? "" : "-rotate-90"} />
                    </button>
                  </h2>
                  <div id={contentId} hidden={!section.expanded}>
                    {section.expanded && section.visibleEntries.length > 0 ? (
                      <div role="listbox" aria-labelledby={headerId} aria-activedescendant={containsFocus ? activeDescendant : undefined}>
                        <ThreadSidebarGroup
                          {...groupInteractions}
                          label={section.label}
                          entries={section.visibleEntries}
                          startIndex={section.startIndex}
                          activitySection={section.value}
                          activityReviewPendingId={activity.pendingId}
                          showWorkspaceLabel
                          onPin={onPin}
                          onUnpin={onUnpin}
                          onArchive={onArchive}
                          onSettle={onActivityReview && section.value === "done" ? (item) => {
                            activity.settle(item);
                            activitySectionRefs.current.get(section.value)?.focus();
                          } : undefined}
                          onRestore={onActivityReview && section.value === "settled" ? (item) => {
                            activity.restore(item);
                            activitySectionRefs.current.get(section.value)?.focus();
                          } : undefined}
                          hasMore={section.visibleEntries.length < section.items.length}
                          onShowMore={() => setVisibleCounts((current) => ({
                            ...current,
                            [section.listKey]: Math.min((current[section.listKey] ?? initialRows) + LOAD_MORE_ROWS, section.items.length),
                          }))}
                        />
                      </div>
                    ) : section.expanded && activityReady && !normalizedQuery ? (
                      <p className="px-2 py-2 text-xs text-zinc-500">{section.value === "settled" && !onActivityReview
                          ? "Settle chats in a Local workspace."
                          : section.empty}</p>
                    ) : null}
                  </div>
                </section>
              );
            })}
            {activityReady && normalizedQuery && activitySections.every((section) => section.items.length === 0) ? (
              <p role="status" className="px-2 py-2 text-xs text-zinc-500">No matching chats</p>
            ) : null}
          </div>
        ) : model.status === "ready" || model.status === "empty" || (retainWorkspaceGroups && model.workspaceGroups.length > 0) ? (
          <div className="space-y-2">
            <div
              role="listbox"
              aria-label="Thread list"
              aria-activedescendant={activeDescendant}
            >
            {pinned.length > 0 ? (
              <section className="mb-5">
                <ThreadSidebarSectionHeader label="Pinned" expanded={isPinnedOpen} onToggle={() => setIsPinnedOpen(!isPinnedOpen)} />
                {isPinnedOpen && <ThreadSidebarGroup
                  pinnedGroup
                  {...groupInteractions}
                  label="Pinned"
                  entries={visiblePinned.map((item) => ({
                    item,
                    workspaceLabel: item.workspaceLabel ?? "Unknown workspace",
                  }))}
                  startIndex={0}
                  onPin={onPin}
                  onUnpin={onUnpin}
                  onArchive={onArchive}
                  hasMore={visiblePinned.length < pinned.length}
                  onShowMore={() => setVisibleCounts((current) => ({
                    ...current,
                    ["\0pinned"]: Math.min((current["\0pinned"] ?? initialRows) + LOAD_MORE_ROWS, pinned.length),
                  }))}
                />}
              </section>
            ) : null}
            {collapsibleProjects ? (
              <ThreadSidebarSectionHeader label="Projects" expanded={isProjectsOpen} onToggle={() => setIsProjectsOpen((open) => !open)}>
                {projectActions}
              </ThreadSidebarSectionHeader>
            ) : (
              <div className="group/projects flex h-11 items-center justify-between px-2">
                <span className="text-[length:var(--lc-text-body)] font-normal text-zinc-400">Projects</span>
                <div className="flex items-center gap-1">{projectActions}</div>
              </div>
            )}
            {collapsibleProjects && isProjectsOpen && (normalizedQuery || statusFilter !== "all") &&
              !groups.some((group) => group.workspaceSelectionId !== recentWorkspaceSelectionId) ? (
              <p className="px-2 py-3 text-xs italic text-zinc-600">No matching projects</p>
            ) : null}
            {visibleGroups.map((group) => {
              const groupEntries = group.visibleThreads.map((item) => ({ item, workspaceLabel: group.label ?? "Unknown workspace" }));
              const startIndex = entries.findIndex((entry) => entry.item.selectionId === groupEntries[0]?.item.selectionId);
              const isRecent = group.workspaceSelectionId === recentWorkspaceSelectionId;
              const isExpanded = !collapsedWorkspaces.has(group.workspaceSelectionId);
              const toggleGroup = () => setCollapsedWorkspaces((current) => {
                const next = new Set(current);
                if (next.has(group.workspaceSelectionId)) next.delete(group.workspaceSelectionId);
                else next.add(group.workspaceSelectionId);
                return next;
              });
              const isManageable = canManageWorkspace?.(group.workspaceSelectionId) ?? true;
              const label = group.label ?? "Unknown workspace";
              const content = <ThreadSidebarGroup
                  {...groupInteractions}
                  key={group.workspaceSelectionId}
                  showWorkspaceLabel={false}
                  label={label}
                  workspaceSelectionId={isRecent ? undefined : group.workspaceSelectionId}
                  expanded={isExpanded}
                  onToggle={isRecent ? undefined : toggleGroup}
                  entries={isExpanded ? groupEntries : []}
                  startIndex={Math.max(0, startIndex)}
                  onPin={onPin}
                  onUnpin={onUnpin}
                  onArchive={onArchive}
                  onCreate={onCreate ? () => onCreate(group.workspaceSelectionId) : undefined}
                  placement={group.placement}
                  onRenameWorkspace={isManageable ? onRenameWorkspace : undefined}
                  onRemoveWorkspace={isManageable ? onRemoveWorkspace : undefined}
                  hasMore={group.visibleThreads.length < group.threads.length}
                  onShowMore={() => setVisibleCounts((current) => ({
                    ...current,
                    [group.workspaceSelectionId]: Math.min((current[group.workspaceSelectionId] ?? initialRows) + LOAD_MORE_ROWS, group.threads.length),
                  }))}
                />;
              return isRecent ? (
                <section key={group.workspaceSelectionId} aria-label="Recents" className="space-y-1 pt-5">
                    <ThreadSidebarSectionHeader label="Recents" expanded={isExpanded} onToggle={toggleGroup}>
                      {onCreate ? <button type="button" aria-label="New chat" title="New chat" onClick={() => onCreate(group.workspaceSelectionId)} className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800/60 hover:text-zinc-200"><SquarePen size={14} aria-hidden="true" /></button> : null}
                    </ThreadSidebarSectionHeader>
                  {isExpanded ? content : null}
                  {isExpanded && group.threads.length === 0 ? <p className="px-2 py-3 text-xs italic text-zinc-600">{normalizedQuery || statusFilter !== "all" ? "No matching chats" : "Chats without a project appear here"}</p> : null}
                </section>
              ) : content;
            })}
            {archived.length > 0 ? (
              <section className="space-y-1">
                <button type="button" aria-expanded={isArchivedOpen} onClick={() => setIsArchivedOpen((open) => !open)} className="flex h-8 w-full items-center justify-between px-2 text-[length:var(--lc-text-meta)] font-normal text-zinc-400 hover:text-zinc-300">
                  <span>Archived</span><span aria-hidden="true">{isArchivedOpen ? "▾" : "▸"}</span>
                </button>
                {isArchivedOpen ? (
                  <ThreadSidebarGroup
                    {...groupInteractions}
                    label="Archived threads"
                    archived
                    entries={visibleArchived.map((item) => ({ item, workspaceLabel: item.workspaceLabel ?? "Unknown workspace" }))}
                    startIndex={entries.findIndex((entry) => entry.item.isArchived)}
                    onUnarchive={onUnarchive}
                    hasMore={visibleArchived.length < archived.length}
                    onShowMore={() => setVisibleCounts((current) => ({
                      ...current,
                      ["\0archived"]: Math.min((current["\0archived"] ?? initialRows) + LOAD_MORE_ROWS, archived.length),
                    }))}
                  />
                ) : null}
              </section>
            ) : null}
            {model.status === "empty" && !collapsibleProjects ? <p className="px-2 py-3 text-xs italic text-zinc-600">No tasks yet</p> : null}
            {model.status === "ready" && hasNoMatches ? <p className="px-2 py-3 text-xs italic text-zinc-600">No matching tasks or projects</p> : null}
            </div>
          </div>
        ) : null}
      </nav>
      {isActivity && activity.error ? (
        <p role="alert" className="shrink-0 px-5 pb-3 text-xs text-red-300">{activity.error}</p>
      ) : null}
      {footer || onOpenSettings || mutationError ? (
        <div className="border-t ui-muted-divider px-4 py-2">
          {mutationError ? <p role="alert" className="px-2 py-3 text-xs text-red-300">{mutationError}</p> : null}
          {footer ?? (onOpenSettings ? <SidebarSettingsButton onOpenSettings={onOpenSettings} /> : null)}
        </div>
      ) : null}
    </aside>
  );
}

export function SidebarSettingsButton({ onOpenSettings }: {
  onOpenSettings: (section?: SettingsSection) => void;
}): React.ReactElement {
  const account = useAppAccount();
  if (account) return <AccountMenu openSettings={onOpenSettings} />;
  return (
    <button
      type="button"
      onClick={() => onOpenSettings()}
      className="inline-flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-900 hover:text-zinc-100"
    >
      <Settings size={15} className="text-zinc-400" aria-hidden="true" />
      Settings
    </button>
  );
}

function matches(item: ThreadSidebarItem, query: string, statusFilter: StatusFilter): boolean {
  return (statusFilter === "all" || item.displayStatus === statusFilter) &&
    (!query || item.title.toLocaleLowerCase().includes(query));
}

function visibleItems(items: readonly ThreadSidebarItem[], limit: number): readonly ThreadSidebarItem[] {
  if (items.length <= limit) return items;
  const selectedIndex = items.findIndex((item) => item.isSelected);
  if (selectedIndex < 0 || selectedIndex < limit) return items.slice(0, limit);
  return [...items.slice(0, limit - 1), items[selectedIndex]!];
}
