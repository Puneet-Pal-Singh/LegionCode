import { useSidebarListState, useSidebarSession, type StatusFilter } from "./ThreadSidebarSession.js";
import { useThreadNavigation } from "./ThreadNavigation.js";
import { chatKey, useSidebarSections, type CreateSectionChat } from "./useSidebarSections.js";
import { SidebarDrag, type SidebarSource, type SidebarTarget } from "./SidebarDrag.js";
import { NewSectionDialog } from "./SectionMenu.js";
import { useProjectPreferences } from "./useProjectPreferences.js";
import { useAppAccount } from "../account/AccountProvider.js";
import { AccountMenu } from "../account/AccountMenu.js";
import type { SettingsSection } from "../settings/settingsCatalog.js";
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, FolderPlus, ListFilter, MoreHorizontal, Search, Settings, SquarePen } from "lucide-react";
import { sidebarChatTree, type HostedSessionPullRequestsResponse, type ThreadSidebarItem, type ThreadSidebarReadModel } from "@legioncode/sdk";
import { ThreadSidebarSectionHeader } from "./ThreadSidebarSectionHeader.js";
import { ThreadSidebarGroup, type ThreadSidebarEntry, type ThreadSidebarGroupProps } from "./ThreadSidebarGroup.js";
import { useThreadSidebarActivity, type SidebarActivitySection } from "./useThreadSidebarActivity.js";
import { useThreadSidebarHistory } from "./useThreadSidebarHistory.js";
import { ThreadSearchDialog } from "./ThreadSearchDialog.js";
import { ThreadAlerts } from "./ThreadAlerts.js";
import { orderSidebarProjects } from "./sidebarOrder.js";
import { useDevicePreferences } from "../settings/devicePreferences.js";
import { SidebarChoiceMenu } from "./SidebarChoiceMenu.js";
import { setSidebarView, useSidebarView } from "./sidebarViewPreference.js";
import { WorkspaceSidebarToggle } from "../workspace/WorkspaceSidebarToggle.js";

type WorkspaceSelectionId = string;

const VIEW_OPTIONS = [
  { value: "projects", label: "Projects" },
  { value: "activity", label: "Activity" },
] as const;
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

export interface ThreadSidebarProps {
  platform?: "web" | "desktop";
  chatLinks?: ReadonlyMap<string, string | undefined>;
  model: ThreadSidebarReadModel;
  chatParents?: ReadonlyMap<string, string>;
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
  onCreateInSection?: CreateSectionChat;
  onMarkRead?: (id: string) => void | Promise<void>;
  /** Presentation metadata only. Every checkout keeps its physical action target. */
  projectRepositories?: ReadonlyMap<string, string>;
  projectLocation?: (id: string) => string | undefined;
  readProjectLocation?: (id: string) => Promise<string>;
  revealProject?: (id: string) => Promise<void>;
  onAddWorkspace?: () => void;
  onRenameWorkspace?: (workspaceSelectionId: WorkspaceSelectionId, newLabel: string) => void | Promise<void>;
  onRemoveWorkspace?: (workspaceSelectionId: WorkspaceSelectionId) => void | Promise<void>;
  canManageWorkspace?: (workspaceSelectionId: WorkspaceSelectionId) => boolean;
  onPin?: (selectionId: string, source?: "drop") => void | Promise<void>;
  onUnpin?: (selectionId: string, source?: "drop") => void | Promise<void>;
  onArchive?: (selectionId: string) => void | Promise<void>;
  onUnarchive?: (selectionId: string) => void | Promise<void>;
  onRenameSession?: (selectionId: string, title: string) => Promise<void>;
  /** Optional host scope gate. Opening a row remains available for access recovery. */
  threadMutationUnavailableReason?: (selectionId: string, action: "organize" | "edit") => string | undefined;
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
}

export function ThreadSidebar(props: ThreadSidebarProps): React.ReactElement {
  const session = useSidebarSession();
  return session ? <SidebarContent {...props} session={session} />
    : <StandaloneSidebar {...props} />;
}

function StandaloneSidebar(props: ThreadSidebarProps) {
  const session = useSidebarListState();
  return <SidebarContent {...props} session={session} />;
}

function SidebarContent({
  session,
  platform = "desktop",
  chatLinks,
  model: source,
  chatParents,
  localMachineName,
  onActivityReview,
  visible = true,
  recentWorkspaceSelectionId,
  collapsibleProjects = Boolean(recentWorkspaceSelectionId),
  retainWorkspaceGroups = false,
  onSelect,
  onCreate,
  onCreateInSection,
  onMarkRead, projectRepositories, projectLocation, revealProject, readProjectLocation,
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
}: ThreadSidebarProps & { session: ReturnType<typeof useSidebarListState> }): React.ReactElement {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const {
    initialRows, visibleCounts, setVisibleCounts, scroll,
    statusFilter, setStatusFilter, isPinnedOpen, setIsPinnedOpen,
    isProjectsOpen, setIsProjectsOpen, isArchivedOpen, setIsArchivedOpen,
    collapsedChats, setCollapsedChats, collapsedWorkspaces, setCollapsedWorkspaces, activityExpansion, setActivityExpansion,
  } = session;
  const { projectOrder, chatOrder, compactRows, confirmArchive, confirmUnpin } = useDevicePreferences();
  const [pendingAction, setPendingAction] = useState<ThreadSidebarGroupProps["pendingAction"]>(null);
  const [previewSelectionId, setPreviewSelectionId] = useState<string | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const view = useSidebarView();
  const isActivity = view === "activity";
  const preferences = useProjectPreferences(source);
  const model = preferences.model;
  const activity = useThreadSidebarActivity(model, onActivityReview, isActivity, threadMutationUnavailableReason);
  const navigation = useThreadNavigation();
  const history = useThreadSidebarHistory(model, id => {
    if (navigation?.unread.has(id)) {
      try { navigation.setUnread(id, false); }
      catch { console.warn("Could not clear this chat’s unread reminder."); }
    }
    onSelect(id);
  });
  const activityId = useId();
  const activitySectionRefs = useRef(new Map<SidebarActivitySection, HTMLButtonElement>());
  const projectRefs = useRef(new Map<string, HTMLButtonElement>());
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const listReady = model.status === "ready" || model.status === "empty";
  const visiblePreviewSelectionId = visible ? previewSelectionId : null;

  useEffect(() => {
    if (visible || previewSelectionId === null) return;
    setPreviewSelectionId(null);
    onPreviewSelectionChange?.(null);
  }, [visible, previewSelectionId, onPreviewSelectionChange]);

  useEffect(() => {
    if (!visible) {
      setIsSearchOpen(false);
      return;
    }
    function shortcut(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" ||
          document.querySelector("dialog[open], [aria-modal=true]") || !searchButtonRef.current?.getClientRects().length) return;
      event.preventDefault();
      searchButtonRef.current.click();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [visible]);

  const layout = useSidebarSections(visible, session);
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!visible || !listReady || !nav.current) return;
    nav.current.scrollTop = scroll.current[view];
  }, [listReady, scroll, view, visible]);
  const [draggingChat, setDraggingChat] = useState(false);
  const chatSection = (item: ThreadSidebarItem) => layout.get(chatKey(item))?.section;
  const projects = useMemo(
    () => isActivity ? [] : orderSidebarProjects(model, projectOrder, chatOrder),
    [model, projectOrder, chatOrder, isActivity],
  );
  function filterStatus(threads: readonly ThreadSidebarItem[]) {
    return statusFilter === "all" ? threads : threads.filter(thread => thread.displayStatus === statusFilter);
  }
  const groups = projects.map(group => {
    const id = group.workspaceSelectionId;
    const repo = platform === "web" ? id : projectLocation?.(id);
    const key = repo && /^[\w.-]+\/[\w.-]+$/u.test(repo) ? "project:" + repo.toLowerCase() : "device-project:" + id;
    const placement = layout.get(key);
    const preference = preferences.values.get(id);
    const recent = id === recentWorkspaceSelectionId;
    const ordered = layout.orderChats(group.threads.filter(item => !chatSection(item)));
    return {
      ...group, projectKey: key, section: recent ? null : placement?.section,
      label: recent ? "Recents" : group.label,
      projectPinned: !recent && (placement?.pinned ?? preference?.pinned),
      allChats: [...group.threads, ...model.pinned.filter(item => item.workspaceSelectionId === id)],
      ordered, threads: filterStatus(ordered),
    };
  });
  const allPinned = isActivity ? [] : layout.orderChats(model.pinned);
  const pinned = filterStatus(allPinned);
  const archived = isActivity || model.status !== "ready" ? [] : filterStatus(model.archived);
  const visiblePinned = isPinnedOpen ? visibleItems(pinned, visibleCounts["\0pinned"] ?? initialRows) : [];
  const pinnedProjects = groups.filter(group => group.projectPinned);
  const custom = layout.sections.map(name => {
    const expanded = !layout.collapsed.has(name);
    const ordered = layout.orderChats(projects.flatMap(group => group.threads.filter(item => chatSection(item) === name)));
    const items = filterStatus(ordered);
    const listKey = "\0section:" + name;
    const rows = expanded ? visibleItems(items, visibleCounts[listKey] ?? initialRows) : [];
    return { name, expanded, ordered, items, listKey,
      entries: rows.map(item => ({ item, workspaceLabel: item.workspaceLabel ?? "No project" })),
      projects: expanded ? groups.filter(group => group.section === name) : [] };
  });
  const orderedGroups = [
    ...(isPinnedOpen ? pinnedProjects : []),
    ...custom.flatMap(section => section.projects),
    ...groups.filter(group => !group.section && !group.projectPinned && group.workspaceSelectionId !== recentWorkspaceSelectionId &&
      (!collapsibleProjects || isProjectsOpen)),
    ...groups.filter(group => group.workspaceSelectionId === recentWorkspaceSelectionId),
  ];
  // A child selected through search, a chat link or history reveals its family.
  const selectedParent = model.selectedSelectionId && chatParents?.get(model.selectedSelectionId);
  useLayoutEffect(() => {
    if (!selectedParent || !visible) return;
    setCollapsedChats(current => {
      if (!current.has(selectedParent)) return current;
      const next = new Set(current);
      next.delete(selectedParent);
      return next;
    });
  }, [selectedParent, model.selectedSelectionId, visible, setCollapsedChats]);
  const toggleChat = (id: string) => setCollapsedChats(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const visibleGroups = orderedGroups.map((group) => ({
    ...group,
    ...sidebarChatTree(group.threads, chatParents, collapsedChats,
      visibleCounts[group.workspaceSelectionId] ?? initialRows,
      chatOrder === "recent" && !group.threads.some(row => layout.get(chatKey(row))?.position !== undefined)),
  }));
  const visibleArchived = visibleItems(archived, visibleCounts["\0archived"] ?? initialRows);
  const activityChats = new Map((isActivity
    ? [...model.pinned, ...model.workspaceGroups.flatMap(group => group.threads)] : [])
    .map(item => [item.selectionId, item]));
  let nextActivityIndex = 0;
  const activitySections = ACTIVITY_SECTIONS.map((section) => {
    const items = activity.groups[section.value];
    const expanded = activityExpansion[section.value] ?? (items.length > 0 && section.value !== "settled");
    const listKey = `\0activity:${section.value}`;
    const tree = sidebarChatTree(expanded ? items : [], chatParents, collapsedChats,
      visibleCounts[listKey] ?? initialRows, true, { section: listKey, chats: activityChats });
    const visibleEntries = tree.visibleThreads.map(item => ({
      item,
      workspaceLabel: item.workspaceSelectionId === recentWorkspaceSelectionId
        ? "No project" : item.workspaceLabel ?? "No project",
    }));
    const startIndex = nextActivityIndex;
    nextActivityIndex += visibleEntries.length;
    return { ...section, items, expanded, listKey, tree, visibleEntries, startIndex };
  }).filter((section) => section.value === "settled" || section.items.length > 0);
  const groupSection = (group: (typeof groups)[number]) => group.workspaceSelectionId === recentWorkspaceSelectionId
    ? "recents" : group.projectPinned ? "pinned" : group.section ? "section:" + group.section : "projects";
  // Keyboard order and rendering use the same flat list of project folders.
  const sectionGroups = (id: string) => visibleGroups.filter(group => groupSection(group) === id);
  const entries: ThreadSidebarEntry[] = isActivity ? activitySections.flatMap((section) => section.visibleEntries) :
    layout.sectionOrder.flatMap(id => {
      if (id === "archived") return isArchivedOpen
        ? visibleArchived.map(item => ({ item, workspaceLabel: item.workspaceLabel ?? "Unknown workspace" })) : [];
      const direct = id === "pinned" ? visiblePinned.map(item => ({ item, workspaceLabel: item.workspaceLabel ?? "Unknown workspace" }))
        : custom.find(section => "section:" + section.name === id)?.entries ?? [];
      return [...direct, ...sectionGroups(id).flatMap(group => collapsedWorkspaces.has(group.workspaceSelectionId)
        ? [] : group.visibleThreads.map(item => ({ item, workspaceLabel: group.label ?? "Unknown workspace" })))];
    });
  const chats = new Map([...allPinned, ...projects.flatMap(group => group.threads)].map(item => [item.selectionId, item]));
  function destination(item: ThreadSidebarItem, target: SidebarTarget) {
    const neighbor = target.chat ? chats.get(target.chat) : undefined;
    const group = groups.find(group => group.workspaceSelectionId === item.workspaceSelectionId);
    // A chat nested in a pinned or sectioned project still belongs to that project.
    if (target.project || (neighbor && !neighbor.isPinned && !chatSection(neighbor))) {
      return group && group.workspaceSelectionId === (target.project ?? neighbor?.workspaceSelectionId)
        ? { rows: group.ordered, section: null, pinned: false, group } : undefined;
    }
    if (target.section === "pinned") return { rows: allPinned, section: null, pinned: true };
    if (target.section === "projects" || target.section === "recents") {
      if (!group || groupSection(group) !== target.section) return;
      return { rows: group.ordered, section: null, pinned: false, group };
    }
    const section = custom.find(row => "section:" + row.name === target.section);
    if (section) return { rows: section.ordered, section: section.name, pinned: false };
  }
  function allow(source: SidebarSource, target: SidebarTarget) {
    if (source.kind === "section") return source.id !== target.section;
    if (source.id === target.chat) return false;
    const item = chats.get(source.id);
    const dest = item && destination(item, target);
    return !!item && !!dest && (item.isPinned === dest.pinned || Boolean(dest.pinned ? onPin : onUnpin));
  }
  async function move(source: SidebarSource, target: SidebarTarget) {
    if (!allow(source, target)) return false;
    if (source.kind === "section") return layout.moveSection(source.id, target.section, target.edge);
    const item = chats.get(source.id);
    if (!item || threadMutationUnavailableReason?.(source.id, "organize")) return false;
    const dest = destination(item, target);
    if (!dest) return false;
    const rows = dest.rows.filter(row => row.selectionId !== source.id);
    const neighbor = rows.findIndex(row => row.selectionId === target.chat);
    if (target.chat && neighbor === -1) return false;
    const index = target.chat ? neighbor + Number(target.edge === "after") : 0;
    rows.splice(index, 0, item);
    if (rows.every((row, i) => row === dest.rows[i])) return false;
    const pinChange = dest.pinned === item.isPinned ? undefined : () => (dest.pinned ? onPin : onUnpin)?.(source.id, "drop");
    if (!await layout.moveChat(item, dest.section, rows, dest.pinned, pinChange)) return false;
    if (target.section === "pinned") setIsPinnedOpen(true);
    if (dest.group) {
      if (target.section === "projects") setIsProjectsOpen(true);
      setCollapsedWorkspaces(current => {
        const next = new Set(current);
        next.delete(item.workspaceSelectionId);
        return next;
      });
    }
    const countKey = dest.group?.workspaceSelectionId ?? (dest.pinned ? "\0pinned" : "\0section:" + dest.section);
    setVisibleCounts(current => ({ ...current, [countKey]: Math.max(current[countKey] ?? initialRows, index + 1) }));
    return true;
  }
  const activeIndex = entries.length === 0 ? 0 : Math.min(focusedIndex, entries.length - 1);
  const hasNoMatches = collapsibleProjects
    ? pinned.length === 0 && groups.every((group) => group.threads.length === 0) && archived.length === 0 && statusFilter !== "all"
    : entries.length === 0 && pinned.length === 0 && archived.length === 0;

  function resetListInteractions(): void {
    setFocusedIndex(0);
    setPendingAction(null);
    if (previewSelectionId !== null) {
      setPreviewSelectionId(null);
      onPreviewSelectionChange?.(null);
    }
  }

  function showProject(workspaceId: string) {
    setIsProjectsOpen(true);
    setStatusFilter("all");
    setCollapsedWorkspaces(current => {
      const next = new Set(current);
      next.delete(workspaceId);
      return next;
    });
    requestAnimationFrame(() => {
      const button = projectRefs.current.get(workspaceId);
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    });
  }

  function closePreview(selectionId: string): void {
    setPreviewSelectionId((current) => current === selectionId ? null : current);
    if (previewSelectionId === selectionId) onPreviewSelectionChange?.(null);
  }

  function openPreview(selectionId: string): void {
    if (!visible || nav.current?.dataset.sidebarDragging) return;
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

  const sectionMenu = (item: ThreadSidebarItem) => layout.menu(chatKey(item), false, () => {
    if (item.isPinned) void onUnpin?.(item.selectionId);
    setIsProjectsOpen(true);
  });
  useLayoutEffect(() => {
    if (!navigation || !visible) return;
    navigation.sections.current = id => {
      if (model.selectedSelectionId !== id) return;
      const selected = model.pinned.find(row => row.selectionId === id)
        ?? model.workspaceGroups.flatMap(group => group.threads).find(row => row.selectionId === id);
      return selected && !selected.isArchived ? sectionMenu(selected) : undefined;
    };
    return () => { navigation.sections.current = null; };
  });

  const groupInteractions = {
    chatLinks: visible ? chatLinks : undefined,
    sectionMenu: visible ? sectionMenu : undefined,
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
    onMarkRead,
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
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+k Meta+k"
      onClick={() => { resetListInteractions(); setIsSearchOpen(true); }}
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

  const projectActions = (
    <>
      {onAddWorkspace ? (
        <button type="button" aria-label="Add project" title="Add project" onClick={onAddWorkspace} className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800/60 hover:text-zinc-200">
          <FolderPlus size={14} aria-hidden="true" />
        </button>
      ) : null}
      {visible && !isSearchOpen && platform === "web" &&
        <SidebarChoiceMenu label="Filter tasks" heading="Show tasks" icon={MoreHorizontal}
          active={statusFilter !== "all"} options={FILTER_OPTIONS} value={statusFilter}
          onChange={value => { resetListInteractions(); setStatusFilter(value); }} />}
    </>
  );

  function renderProject(group: (typeof visibleGroups)[number]) {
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
        projectButtonRef={element => {
          if (element) projectRefs.current.set(group.workspaceSelectionId, element);
          else projectRefs.current.delete(group.workspaceSelectionId);
        }}
        workspaceSelectionId={isRecent ? undefined : group.workspaceSelectionId}
        expanded={isExpanded}
        onToggle={isRecent ? undefined : toggleGroup}
        entries={isExpanded ? groupEntries : []}
        branches={group.branches}
        onToggleChat={toggleChat}
        startIndex={Math.max(0, startIndex)}
        onPin={onPin}
        onUnpin={onUnpin}
        onArchive={onArchive}
        onCreate={onCreate ? () => onCreate(group.workspaceSelectionId) : undefined}
        placement={group.placement}
        project={visible ? {
          sections: layout.menu(group.projectKey, true, () => setIsProjectsOpen(true)),
          pinned: Boolean(group.projectPinned), chats: group.allChats,
          location: projectLocation?.(group.workspaceSelectionId) ?? (platform === "web" ? group.workspaceSelectionId : group.label),
          onReadLocation: group.placement === "local" && readProjectLocation ? () => readProjectLocation(group.workspaceSelectionId) : undefined,
          onReveal: group.placement === "local" && revealProject ? () => revealProject(group.workspaceSelectionId) : undefined,
          onMarkRead: onMarkRead && (async id => {
            await onMarkRead(id);
            navigation?.setUnread(id, false);
          }), onPinChange: pinned => {
            layout.pin(group.projectKey, pinned);
            if (pinned) setIsPinnedOpen(true);
            else setIsProjectsOpen(true);
          },
          onRename: name => isManageable && onRenameWorkspace
            ? onRenameWorkspace(group.workspaceSelectionId, name)
            : preferences.rename(group.workspaceSelectionId, name),
        } : undefined}
        onRemoveWorkspace={isManageable ? onRemoveWorkspace : undefined}
        hasMore={group.hasMore}
        onShowMore={() => setVisibleCounts((current) => ({
          ...current,
          [group.workspaceSelectionId]: Math.min((current[group.workspaceSelectionId] ?? initialRows) + LOAD_MORE_ROWS, group.threads.length),
        }))}
      />;
    return isRecent ? (
      <section key="recents" data-sidebar-section="recents" aria-label="Recents" className="space-y-1 mb-5">
          <ThreadSidebarSectionHeader label="Recents" expanded={isExpanded} onToggle={toggleGroup}>
            {onCreate ? <button type="button" aria-label="New chat" title="New chat" onClick={() => onCreate(group.workspaceSelectionId)} className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800/60 hover:text-zinc-200"><SquarePen size={14} aria-hidden="true" /></button> : null}
          </ThreadSidebarSectionHeader>
        {isExpanded ? content : null}
        {isExpanded && group.threads.length === 0 ? <p className="px-2 py-3 text-xs italic text-zinc-600">{statusFilter !== "all" ? "No matching chats" : "Chats without a project appear here"}</p> : null}
      </section>
    ) : content;
  }

  function renderProjects(id: string) {
    return sectionGroups(id).map(renderProject);
  }

  function renderSection(id: string) {
    if (id === "pinned") return pinned.length > 0 || pinnedProjects.length > 0 || (draggingChat && onPin) ? (
      <section key={id} data-sidebar-section={id} className="mb-5">
        <ThreadSidebarSectionHeader label="Pinned" expanded={isPinnedOpen} onToggle={() => setIsPinnedOpen(!isPinnedOpen)} />
        {isPinnedOpen && pinned.length > 0 && <ThreadSidebarGroup
          pinnedGroup
          {...groupInteractions}
          label="Pinned"
          entries={visiblePinned.map((item) => ({
            item,
            workspaceLabel: item.workspaceLabel ?? "Unknown workspace",
          }))}
          startIndex={entries.findIndex(entry => entry.item === visiblePinned[0])}
          onPin={onPin}
          onUnpin={onUnpin}
          onArchive={onArchive}
          hasMore={visiblePinned.length < pinned.length}
          onShowMore={() => setVisibleCounts((current) => ({
            ...current,
            ["\0pinned"]: Math.min((current["\0pinned"] ?? initialRows) + LOAD_MORE_ROWS, pinned.length),
          }))}
        />}
        {renderProjects(id)}
      </section>
    ) : null;
    if (id.startsWith("section:")) {
      const section = custom.find(item => "section:" + item.name === id);
      if (!section) return null;
      const { name, expanded, entries: rows, items, listKey } = section;
      return <section key={id} data-sidebar-section={id} className="mb-5" aria-label={name}>
        <ThreadSidebarSectionHeader label={name} expanded={expanded}
          sectionActions={visible ? {
            onCreate: onCreateInSection ? () => void layout.startChat(name, onCreateInSection) : undefined,
            starting: layout.starting,
          } : undefined}
          onToggle={() => layout.setCollapsed(current => {
            const next = new Set(current);
            if (expanded) next.add(name); else next.delete(name);
            return next;
          })} />
        {rows.length > 0 && <ThreadSidebarGroup {...groupInteractions} label={name} entries={rows}
          startIndex={entries.findIndex(entry => entry.item === rows[0]?.item)}
          onPin={onPin} onUnpin={onUnpin} onArchive={onArchive}
          hasMore={rows.length < items.length}
          onShowMore={() => setVisibleCounts(current => ({ ...current, [listKey]: rows.length + LOAD_MORE_ROWS }))} />}
        {renderProjects(id)}
      </section>;
    }
    if (id === "recents") return renderProjects(id);
    if (id === "projects") return <section key={id} data-sidebar-section={id} className="mb-5">
      {collapsibleProjects ? (
        <ThreadSidebarSectionHeader label="Projects" expanded={isProjectsOpen} onToggle={() => setIsProjectsOpen((open) => !open)}>
          {projectActions}
        </ThreadSidebarSectionHeader>
      ) : (
        <div className="group/projects flex h-11 items-center justify-between px-2">
          <span tabIndex={0} data-sidebar-handle="" data-sidebar-title="Projects" aria-keyshortcuts="Alt+Space" className="flex-1 text-[length:var(--lc-text-body)] font-normal text-zinc-400">Projects</span>
          <div className="flex items-center gap-1">{projectActions}</div>
        </div>
      )}
      {collapsibleProjects && isProjectsOpen && (statusFilter !== "all") &&
        !groups.some((group) => group.workspaceSelectionId !== recentWorkspaceSelectionId) ? (
        <p className="px-2 py-3 text-xs italic text-zinc-600">No matching projects</p>
      ) : null}
      {renderProjects(id)}
    </section>;
    return id === "archived" && archived.length > 0 ? (
      <section key={id} data-sidebar-section={id} className="space-y-1">
        <button data-sidebar-handle="" data-sidebar-title="Archived" aria-keyshortcuts="Alt+Space" type="button" aria-expanded={isArchivedOpen} onClick={() => setIsArchivedOpen((open) => !open)} className="flex h-8 w-full items-center justify-between px-2 text-[length:var(--lc-text-meta)] font-normal text-zinc-400 hover:text-zinc-300">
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
    ) : null;
  }

  return (
    <aside className="lc-thread-sidebar w-full overflow-hidden" aria-label="Workspace navigation">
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
      <div className={`flex shrink-0 items-center gap-2 pl-5 pr-4 ${platform === "web" ? "h-[var(--lc-workspace-header-height,4rem)]" : "h-16"}`}>
        <div className="min-w-0 flex-1 text-[1.4rem]">{brand}</div>
        {visible && !isSearchOpen && <SidebarChoiceMenu label="Sidebar view" heading="View" icon={ListFilter}
          options={VIEW_OPTIONS} value={view} onChange={next => { resetListInteractions(); setSidebarView(next); }} />}
        {searchButton}
        {platform === "web" && sidebarToggle}
      </div>

      <div data-testid="sidebar-utility" className="shrink-0 px-3 pb-2 pt-1">
        <div className="space-y-1">
          {onCreate ? (
            <button
              type="button"
              onClick={() => onCreate()}
              className="grid h-11 w-full grid-cols-[2.75rem_minmax(0,1fr)] items-center rounded-lg text-left text-[length:var(--lc-text-body)] font-normal text-zinc-300 transition-colors hover:bg-zinc-800/65 hover:text-white"
            >
              <span className="flex items-center justify-center"><SquarePen size={17} aria-hidden="true" /></span>
              <span>New chat</span>
            </button>
          ) : null}
        </div>
      </div>
      {visible && isSearchOpen && (
        <ThreadSearchDialog projectRepositories={projectRepositories} model={model} platform={platform} recentWorkspaceSelectionId={recentWorkspaceSelectionId}
          onSelect={history.select} onProject={isActivity ? undefined : showProject}
          onCreate={onCreate} onAddWorkspace={onAddWorkspace} onOpenSettings={onOpenSettings}
          dismiss={() => { setIsSearchOpen(false); searchButtonRef.current?.focus(); }} />
      )}

      <nav ref={nav} onScroll={({ currentTarget }) => {
        if (visible && listReady && currentTarget.clientHeight) scroll.current[view] = currentTarget.scrollTop;
      }} className="sidebar-scroll-region flex-1 overflow-y-auto px-3 pb-3 pt-2" aria-label="Threads">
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
                  className={section.value === "settled" ? "mt-auto pt-2" : undefined}
                >
                  <div className="flex items-center gap-1">
                    <h2 className="min-w-0 flex-1">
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
                          setActivityExpansion((current) => ({ ...current, [section.value]: !section.expanded }));
                          resetListInteractions();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowDown" && section.visibleEntries.length > 0) {
                            event.preventDefault();
                            focusAt(section.startIndex);
                          }
                        }}
                        className="lc-thread-section-toggle flex h-11 w-full items-center gap-2 rounded-md px-2 text-left text-[length:var(--lc-text-body)] font-normal text-zinc-400 transition-colors hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-500"
                      >
                        <span className="flex-1 truncate">{section.label}</span>
                        <span className="text-[length:var(--lc-text-meta)] tabular-nums text-zinc-400">{section.items.length}</span>
                        <ChevronDown size={14} aria-hidden="true" className={section.expanded ? "" : "-rotate-90"} />
                      </button>
                    </h2>
                    {section.value === "done" && (activity.progress || activity.eligibleCount > 1) && (
                      <button
                        type="button"
                        className="shrink-0 rounded-md px-2 py-1 text-[length:var(--lc-text-meta)] text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-zinc-500 disabled:cursor-wait"
                        disabled={activity.pendingId !== null}
                        title={`Move ${activity.eligibleCount} finished chats to Settled, including chats under Show more. Move any chat back to Done later.`}
                        onClick={() => {
                          activitySectionRefs.current.get("settled")?.focus({ preventScroll: true });
                          activity.settleAll();
                        }}
                      >
                        {activity.progress ?? (activity.eligibleCount === section.items.length
                          ? "Settle all" : `Settle ${activity.eligibleCount}`)}
                      </button>
                    )}
                  </div>
                  <div id={contentId} hidden={!section.expanded}>
                    {section.expanded && section.items.length > 0 ? (
                      <div role="listbox" aria-labelledby={headerId} aria-activedescendant={containsFocus ? activeDescendant : undefined}>
                        <ThreadSidebarGroup
                          {...groupInteractions}
                          label={section.label}
                          entries={section.visibleEntries}
                          branches={section.tree.branches}
                          activityHeadings={section.tree.headings}
                          onToggleChat={toggleChat}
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
                          hasMore={section.tree.hasMore}
                          onShowMore={() => setVisibleCounts((current) => ({
                            ...current,
                            [section.listKey]: Math.min((current[section.listKey] ?? initialRows) + LOAD_MORE_ROWS, section.items.length),
                          }))}
                        />
                      </div>
                    ) : section.expanded && listReady ? (
                      <p className="px-2 py-2 text-xs text-zinc-500">{section.value === "settled" && !onActivityReview
                          ? "Settle chats in a Local workspace."
                          : section.empty}</p>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        ) : model.status === "ready" || model.status === "empty" || (retainWorkspaceGroups && model.workspaceGroups.length > 0) ? (
          <div className="space-y-2">
            <div
              role="listbox"
              aria-label="Thread list"
              aria-activedescendant={activeDescendant}
            >
            {layout.sectionOrder.map(renderSection)}
            {model.status === "empty" && !collapsibleProjects ? <p className="px-2 py-3 text-xs italic text-zinc-600">No tasks yet</p> : null}
            {model.status === "ready" && hasNoMatches ? <p className="px-2 py-3 text-xs italic text-zinc-600">No matching tasks or projects</p> : null}
            </div>
          </div>
        ) : null}
      </nav>
      <SidebarDrag nav={nav} enabled={visible && !isActivity && !isSearchOpen} move={move} allow={allow}
        onStart={source => {
          setDraggingChat(source?.kind === "chat");
          if (source && previewSelectionId) closePreview(previewSelectionId);
        }} />
      {isActivity && activity.error ? (
        <p role="alert" className="shrink-0 px-5 pb-3 text-xs text-red-300">{activity.error}</p>
      ) : null}
      {layout.dialog && <NewSectionDialog {...layout.dialog} />}
      {layout.error && <button type="button" role="alert" onClick={layout.dismiss} className="px-3 py-2 text-xs text-amber-300">{layout.error} ×</button>}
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

function visibleItems(items: readonly ThreadSidebarItem[], limit: number): readonly ThreadSidebarItem[] {
  if (items.length <= limit) return items;
  const selectedIndex = items.findIndex((item) => item.isSelected);
  if (selectedIndex < 0 || selectedIndex < limit) return items.slice(0, limit);
  return [...items.slice(0, limit - 1), items[selectedIndex]!];
}
