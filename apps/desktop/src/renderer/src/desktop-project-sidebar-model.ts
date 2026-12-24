import {
  projectSidebarTerminalTurn, projectThreadSidebar, sidebarChatParents, type ProjectThreadSidebarInput,
  type ThreadSidebarWorkspaceInput, type ThreadSidebarItem,
} from "@legioncode/sdk";
import { ThreadIdSchema } from "@repo/platform-protocol";
import type { DesktopCloudProjects } from "./useDesktopHostedSessions";

export type Location = "local" | "cloud";
export interface LocalProjects extends ProjectThreadSidebarInput {
  readonly localParents?: ReadonlyMap<string, string>;
  readonly repositories: ReadonlyMap<string, string>;
  readonly selectedWorkspace: string | null;
}

export const desktopRecents = "cloud:no-project";

/** Folder identity owns navigation. A repository match can group chats,
 * but only a one-to-one match can authorize handoff routing. */
export function desktopProjectSidebar(
  local: LocalProjects | null, hosted: DesktopCloudProjects["sessions"], location: Location,
  setupChatIds: ReadonlySet<string>,
) {
  const localToCloud = new Map<string, string>();
  const cloudToLocal = new Map<string, string>();
  const repositoryByWorkspace = new Map<string, string>();
  const localRepositories = new Map<string, string[]>();
  for (const [id, repository] of local?.repositories ?? []) {
    const key = repository.toLowerCase();
    repositoryByWorkspace.set(id, repository);
    const roots = localRepositories.get(key);
    if (roots) roots.push(id);
    else localRepositories.set(key, [id]);
  }
  const cloudRepositories = new Map<string, string | null>();
  const workspaces = new Map<string, ThreadSidebarWorkspaceInput>();
  for (const project of local?.workspaces ?? []) {
    if (project.workspaceId) workspaces.set(project.workspaceId, project);
  }
  for (const { workspaceId } of local?.threads ?? []) {
    if (workspaceId && !workspaces.has(workspaceId)) workspaces.set(workspaceId, {
      workspaceId, label: "Unlinked local folder", placement: "local",
    });
  }
  const cloudTargets = new Map<string, string | null>();
  for (const { workspace, repository } of hosted.workspaces) {
    const key = (repository.owner + "/" + repository.name).toLowerCase();
    if (workspace.status !== "active" || workspace.repoId !== repository.id) continue;
    const groupId = "cloud:workspace:" + workspace.id;
    cloudTargets.set(groupId, workspace.id);
    if (repository.provider === "github" && key === repository.fullName.toLowerCase()) {
      repositoryByWorkspace.set(groupId, repository.fullName);
      cloudRepositories.set(key, cloudRepositories.has(key) ? null : workspace.id);
    }
    workspaces.set(groupId, { workspaceSelectionId: groupId, workspaceId: null,
      label: workspace.name.trim() && workspace.name !== repository.fullName ? workspace.name.trim() : repository.name,
      placement: "hosted" });
  }
  // Show each hosted chat once. Prefer a matching folder name, then stable
  // identity so selecting another clone or sorting by activity cannot move it.
  const displayParent = new Map<string, string>();
  const hostedGroup = new Map<string, string>();
  for (const [repository, cloudId] of cloudRepositories) {
    const roots = localRepositories.get(repository)?.filter(id => workspaces.has(id));
    if (!roots?.length || !cloudId) continue;
    const name = repository.split("/")[1];
    roots.sort();
    const localId = roots.find(id => workspaces.get(id)?.label?.toLowerCase() === name) ?? roots[0]!;
    const groupId = "cloud:workspace:" + cloudId;
    displayParent.set(groupId, localId);
    hostedGroup.set(localId, groupId);
    if (location === "cloud") cloudTargets.set(localId, cloudId);
    if (roots.length === 1) {
      localToCloud.set(localId, cloudId);
      cloudToLocal.set(cloudId, localId);
    }
  }
  const cloudSessions = new Set<string>();
  const setupProjects = new Set<string>();
  const cloudThreads = hosted.sessions.map((item) => {
    cloudSessions.add(item.id);
    const setup = setupChatIds.has(item.id);
    if (setup && item.workspaceId) setupProjects.add(item.workspaceId);
    const workspaceSelectionId = !setup && item.workspaceId ? "cloud:workspace:" + item.workspaceId : desktopRecents;
    if (!workspaces.has(workspaceSelectionId)) {
      cloudTargets.set(workspaceSelectionId, null);
      workspaces.set(workspaceSelectionId, {
        workspaceId: null, workspaceSelectionId, placement: "hosted",
        label: workspaceSelectionId === desktopRecents ? "Recents" : item.repository || "Unavailable cloud project",
      });
    }
    return {
      selectionId: item.id, threadId: ThreadIdSchema.safeParse(item.threadId).data ?? null,
      workspaceId: null, workspaceSelectionId,
      title: item.title, updatedAt: item.updatedAt, pinnedAt: item.pinnedAt, archivedAt: item.archivedAt,
      displayStatus: item.status, isUnread: Boolean(item.lastTerminalTurnId && item.lastTerminalTurnId !== item.lastAcknowledgedTerminalTurnId),
      activityRun: item.status === "running" && item.waitingForInputTurnId
        ? { id: item.waitingForInputTurnId, needsInput: true }
        : projectSidebarTerminalTurn(item.lastTerminalTurn) ?? (item.lastTerminalTurnId
          ? { id: item.lastTerminalTurnId, isTerminal: true as const } : undefined),
      activityContext: item.activityContext,
      activityReview: item.activityReview,
    };
  });
  const hasMetadata = workspaces.size > 0 || local?.threads.length || cloudThreads.length;
  const model = projectThreadSidebar({
    state: hasMetadata ? { status: "ready" } : local?.state ?? { status: "loading" },
    workspaces: [...workspaces.values()],
    threads: [...(local?.threads ?? []), ...cloudThreads],
    selectedSelectionId: location === "local" ? local?.selectedSelectionId ?? null : hosted.selectedSession?.id ?? null,
  });

  const groups = new Map(model.workspaceGroups.map(group => [group.workspaceSelectionId, group]));
  // Preserve the actual session id, workspace and placement. The display
  // selection is shared by search, drag, pin and project-level actions.
  function inProject(item: ThreadSidebarItem) {
    const id = displayParent.get(item.workspaceSelectionId);
    const parent = id && groups.get(id);
    return parent ? { ...item, workspaceSelectionId: parent.workspaceSelectionId, workspaceLabel: parent.label } : item;
  }
  const workspaceGroups = model.workspaceGroups.filter(group => {
    if (displayParent.has(group.workspaceSelectionId)) return false;
    const cloudId = cloudTargets.get(group.workspaceSelectionId);
    return group.placement !== "hosted" || !cloudId || !setupProjects.has(cloudId) || group.threads.length > 0;
  }).map(group => {
    const id = hostedGroup.get(group.workspaceSelectionId);
    const other = id && groups.get(id);
    if (!other) return group;
    return { ...group, threads: [...group.threads, ...other.threads.map(inProject)].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.selectionId.localeCompare(b.selectionId)) };
  });
  const localWorkspaces = new Map<string, string>();
  for (const thread of local?.threads ?? []) {
    const id = thread.workspaceId && localToCloud.get(thread.workspaceId);
    if (id && !thread.archivedAt) localWorkspaces.set(thread.selectionId, id);
  }
  const chatParents = new Map(sidebarChatParents(hosted.sessions, localWorkspaces));
  if (local?.localParents?.size) {
    const byId = new Map(local.threads.map(thread => [thread.selectionId, thread]));
    for (const [childId, parentId] of local.localParents) {
      const child = byId.get(childId);
      const parent = byId.get(parentId);
      if (child?.workspaceId && child.workspaceId === parent?.workspaceId &&
          childId !== parentId && !child.archivedAt && !parent.archivedAt) chatParents.set(childId, parentId);
    }
  }
  return {
    chatParents,
    repositoryByWorkspace,
    model: { ...model, workspaceGroups, pinned: model.pinned.map(inProject), archived: model.archived.map(inProject) },
    localToCloud, cloudToLocal, cloudSessions, cloudTargets,
    selectedLocal: local?.selectedWorkspace ?? null,
    selectedCloud: hosted.selectedSession ? hosted.selectedSession.workspaceId : hosted.workspaceSelection?.workspaceId ?? null,
  };
}
