import { WorkspaceIdSchema } from "@repo/platform-protocol";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { ThreadSidebar, useSessionPullRequests, useSetupChatIds, type ThreadSidebarProps, type DeviceAgentRequest } from "@legioncode/client-ui";
import { desktopRecents, desktopProjectSidebar, type LocalProjects, type Location } from "./desktop-project-sidebar-model";
import { useCloudThreadLink } from "./useCloudThreadLink";
import type { DesktopCloudProjects } from "./useDesktopHostedSessions";

type Destination = { kind: "local-welcome"; input: string; cloudProject: string | null; chooseFolder: boolean } |
  { kind: "worktrees"; id: string; grant: string } | { kind: "agent-settings"; request: DeviceAgentRequest } | { kind: "thread"; id: string } | { kind: "project"; id: string } | { kind: "picker" };
type Pending = { owner: string | null; location: Location; destination: Destination };
type Actions = Omit<ThreadSidebarProps, "model">;

export function useDesktopProjectNavigationShell(
  cloud: DesktopCloudProjects, location: Location, change: (location: Location) => void,
) {
  const [local, setLocal] = useState<LocalProjects | null>(null);
  const localActions = useRef<Actions | null>(null);
  const { sessions } = cloud;
  const setupChatIds = useSetupChatIds(cloud.metadataClient, sessions.sessions);
  const lists = useMemo(() => desktopProjectSidebar(local, sessions, location, setupChatIds), [
    local, location, setupChatIds, sessions.selectedSession, sessions.workspaceSelection, sessions.sessions, sessions.workspaces,
  ]);
  const pending = useRef<Pending | null>(null);
  const [, requestNavigation] = useReducer((revision: number) => revision + 1, 0);
  const environmentGuard = useRef<((proceed: () => void) => void) | null>(null);
  const navigate = (next: Location, destination?: Destination) => {
    pending.current = destination ? { location: next, destination, owner: cloud.accountKey } : null;
    // Opening a worker from Cloud leaves placement unchanged. Wake the
    // destination sidebar so it consumes this request on the next commit.
    if (destination && next === location) requestNavigation();
    change(next);
  };
  const open = (next: Location, destination?: Destination) => {
    if (next !== location && environmentGuard.current) environmentGuard.current(() => navigate(next, destination));
    else navigate(next, destination);
  };
  // The setup editor has already saved and pinned this chat before navigation.
  const openSavedSetup = () => navigate("cloud");
  const link = useCloudThreadLink(cloud, id => open("cloud", { kind: "thread", id }));
  const switchLocation = (next: Location) => {
    if (next === location) return;
    const { selectedLocal, selectedCloud } = lists;
    const id = next === "cloud" ? selectedLocal && lists.localToCloud.get(selectedLocal)
      : selectedCloud && lists.cloudToLocal.get(selectedCloud);
    if (id && id !== (next === "cloud" ? selectedCloud : selectedLocal)) {
      open(next, { kind: "project", id });
    } else if (!id && next === "cloud" && selectedLocal && cloud.binding) {
      open(next, { kind: "picker" });
    } else open(next);
  };
  return { cloud, lists, link, setLocal, localActions, location, pending, open, switchLocation, environmentGuard, openSavedSetup };
}

export const DesktopNavigation = createContext<ReturnType<typeof useDesktopProjectNavigationShell> | null>(null);

export function useProjectNavigation() {
  const navigation = useContext(DesktopNavigation);
  if (!navigation) throw new Error("Desktop project navigation requires an account.");
  return navigation;
}

/** Activate a view before invoking its commands so grant and draft checks
 * run against the destination controller, never a stale hidden callback. */
export function DesktopProjectSidebar({ location, onNewProject, onOpenDeviceAgent, onOpenWorktrees, ...actions }: Actions & {
  location: Location;
  onNewProject?: () => void;
  onOpenWorktrees?: (id: string, grant: string) => void;
  onOpenDeviceAgent?: (request: DeviceAgentRequest) => void;
}) {
  const { cloud, lists, location: active, localActions, pending, open } = useProjectNavigation();
  const { sessions } = cloud;
  useLayoutEffect(() => {
    if (location === "local") localActions.current = actions;
    return () => { if (localActions.current === actions) localActions.current = null; };
  });
  useLayoutEffect(() => {
    const request = pending.current;
    if (!request || request.location !== location || active !== location) return;
    // The local composer consumes welcome text only after its grants are ready.
    if (request.destination.kind === "local-welcome") return;
    pending.current = null;
    if (request.owner !== cloud.accountKey) return;
    const destination = request.destination;
    if (destination.kind === "thread") actions.onSelect(destination.id);
    else if (destination.kind === "worktrees") onOpenWorktrees?.(destination.id, destination.grant);
    else if (destination.kind === "agent-settings") onOpenDeviceAgent?.(destination.request);
    else if (destination.kind === "picker") actions.onAddWorkspace?.();
    else actions.onCreate?.(destination.id);
  });
  const boundSessions = useMemo(() => sessions.sessions.filter(session => session.workspaceId), [sessions.sessions]);
  const metadata = cloud.metadataClient;
  const readPullRequests = useCallback(async (id: string, signal: AbortSignal) => {
    if (!metadata) throw new Error("Cloud account unavailable");
    return metadata.getSessionPullRequests(id, signal);
  }, [metadata]);
  const requests = useSessionPullRequests(boundSessions,
    active === location && actions.visible !== false && metadata ? cloud.accountKey : null, readPullRequests);
  if (location !== active) return null;

  // Session commands publish their own account-scoped error. Row buttons are
  // fire-and-forget, while rename and review must propagate failures to dialogs.
  const update = async (operation: Promise<unknown>, source?: "drop") => {
    try { await operation; } catch (error) {
      // A failed drop also needs to roll back its saved sidebar placement.
      if (source === "drop") throw error;
    }
  };
  const cloudActions: Actions = {
    onMarkRead: sessions.markRead,
    onSelect: sessions.selectSession,
    onPin: (id, source) => update(sessions.pinSession(id), source),
    onUnpin: (id, source) => update(sessions.unpinSession(id), source),
    onArchive: id => update(sessions.archiveSession(id)),
    onUnarchive: id => update(sessions.unarchiveSession(id)),
    onRenameSession: async (id, title) => { await sessions.renameSession(id, title); },
    onActivityReview: sessions.setActivityReview,
    threadMutationUnavailableReason: () => sessions.mutating ? "Wait for the current cloud task change to finish." : undefined,
  };
  const owner = (id: string) => lists.cloudSessions.has(id) ? cloudActions : localActions.current;
  const select = (id: string) => {
    const next = lists.cloudSessions.has(id) ? "cloud" : "local";
    if (location === next) actions.onSelect(id);
    else open(next, { kind: "thread", id });
  };
  const create = (workspaceId?: string) => {
    if (!workspaceId || workspaceId === desktopRecents) return actions.onCreate?.();
    const target = lists.cloudTargets.get(workspaceId);
    const next = target === undefined ? "local" : "cloud";
    if (target === null) {
      if (location === "cloud") actions.onAddWorkspace?.();
      else open("cloud", { kind: "picker" });
    } else if (location === next) actions.onCreate?.(target ?? workspaceId);
    else open(next, { kind: "project", id: target ?? workspaceId });
  };
  return <ThreadSidebar {...actions} onAddWorkspace={onNewProject ?? actions.onAddWorkspace} model={lists.model} collapsibleProjects retainWorkspaceGroups
    projectRepositories={lists.repositoryByWorkspace}
    recentWorkspaceSelectionId={desktopRecents}
    pullRequestsBySessionId={requests.pullRequestsBySessionId}
    onVisibleSelectionChange={requests.handleVisibleSessionChange}
    onPreviewSelectionChange={requests.prioritizeSession}
    mutationError={actions.mutationError ?? (location === "local" ? sessions.error : null)}
    onSelect={select} onCreate={create}
    projectLocation={id => id.startsWith("cloud:workspace:") || lists.localToCloud.has(id) ? lists.repositoryByWorkspace.get(id) : undefined}
    readProjectLocation={id => window.desktop.projectDisplayPath(WorkspaceIdSchema.parse(id))}
    revealProject={id => window.desktop.openWorkspaceFile({ workspaceId: WorkspaceIdSchema.parse(id), path: ".", target: "finder" })}
    onMarkRead={id => owner(id)?.onMarkRead?.(id)}
    onPin={(id, source) => owner(id)?.onPin?.(id, source)} onUnpin={(id, source) => owner(id)?.onUnpin?.(id, source)}
    onArchive={id => owner(id)?.onArchive?.(id)} onUnarchive={id => owner(id)?.onUnarchive?.(id)}
    onRenameSession={async (id, title) => {
      const rename = owner(id)?.onRenameSession;
      if (!rename) throw new Error("This chat is unavailable.");
      await rename(id, title);
    }}
    onActivityReview={async (id, turn, settled) => {
      const review = owner(id)?.onActivityReview;
      if (!review) throw new Error("This chat is unavailable for review.");
      await review(id, turn, settled);
    }}
    threadMutationUnavailableReason={(id, action) => owner(id)?.threadMutationUnavailableReason?.(id, action)}
  />;
}
