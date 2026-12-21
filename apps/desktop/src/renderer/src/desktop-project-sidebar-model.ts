import {
  projectSidebarTerminalTurn, projectThreadSidebar, type ProjectThreadSidebarInput,
  type ThreadSidebarWorkspaceInput, type ThreadSidebarWorkspaceGroup,
} from "@legioncode/sdk";
import { ThreadIdSchema } from "@repo/platform-protocol";
import type { DesktopCloudProjects } from "./useDesktopHostedSessions";

export type Location = "local" | "cloud";
export interface LocalProjects extends ProjectThreadSidebarInput {
  readonly repositories: ReadonlyMap<string, string>;
  readonly selectedWorkspace: string | null;
}

export const desktopRecents = "cloud:no-project";

/** Group only an unambiguous pair. Each row keeps its original workspace,
 * selection and placement, including in search, pinned and archived views. */
export function desktopProjectSidebar(
  local: LocalProjects | null, hosted: DesktopCloudProjects["sessions"], location: Location,
  setupChatIds: ReadonlySet<string>,
) {
  const localToCloud = new Map<string, string>();
  const cloudToLocal = new Map<string, string>();
  const repositoryByWorkspace = new Map<string, string>();
  const localRepositories = new Map<string, string | null>();
  for (const [id, repository] of local?.repositories ?? []) {
    const key = repository.toLowerCase();
    repositoryByWorkspace.set(id, repository);
    localRepositories.set(key, localRepositories.has(key) ? null : id);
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
  for (const [repository, cloudId] of cloudRepositories) {
    const localId = localRepositories.get(repository);
    if (localId && cloudId) {
      localToCloud.set(localId, cloudId);
      cloudToLocal.set(cloudId, localId);
      if (location === "cloud") cloudTargets.set(localId, cloudId);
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
  const workspaceGroups = model.workspaceGroups.filter(group => {
    const cloudId = cloudTargets.get(group.workspaceSelectionId);
    if (group.placement !== "hosted" || !cloudId) return true;
    if (setupProjects.has(cloudId) && !group.threads.length) return false;
    return !cloudToLocal.has(cloudId);
  }).map(group => {
    const cloudId = localToCloud.get(group.workspaceSelectionId);
    const other = cloudId && groups.get("cloud:workspace:" + cloudId);
    if (!other) return group;
    return { ...group, threads: [...group.threads, ...other.threads].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.selectionId.localeCompare(b.selectionId)) };
  });
  // Pinned chats live outside workspaceGroups. Count them under the same
  // unambiguous local folder as their unpinned Cloud neighbours.
  const pinned = model.pinned.map(item => {
    const cloudId = cloudTargets.get(item.workspaceSelectionId);
    const localId = cloudId && cloudToLocal.get(cloudId);
    return localId ? { ...item, workspaceSelectionId: localId } : item;
  });
  return {
    checkouts: checkoutLabels(workspaceGroups, repositoryByWorkspace, localToCloud),
    model: { ...model, workspaceGroups, pinned }, localToCloud, cloudToLocal, cloudSessions, cloudTargets,
    selectedLocal: local?.selectedWorkspace ?? null,
    selectedCloud: hosted.selectedSession ? hosted.selectedSession.workspaceId : hosted.workspaceSelection?.workspaceId ?? null,
  };
}

// Presentation only. Multiple roots never gain a handoff, create target or
// grant through this index. Only authenticated owner/name pairs share a heading.
function checkoutLabels(
  groups: readonly ThreadSidebarWorkspaceGroup[],
  repositories: ReadonlyMap<string, string>,
  linked: ReadonlyMap<string, string>,
) {
  const names = new Map<string, number>();
  const byRepository = new Map<string, ThreadSidebarWorkspaceGroup[]>();
  for (const group of groups) {
    const name = group.label?.toLowerCase();
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
    const repo = repositories.get(group.workspaceSelectionId)?.toLowerCase();
    if (!repo || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/u.test(repo)) continue;
    const bucket = byRepository.get(repo);
    if (bucket) bucket.push(group);
    else byRepository.set(repo, [group]);
  }

  const result = new Map<string, { repository: string; location: string }>();
  for (const bucket of byRepository.values()) {
    const first = bucket[0]!;
    if (bucket.length === 1 && (names.get(first.label?.toLowerCase() ?? "") ?? 0) < 2) continue;
    const repository = repositories.get(first.workspaceSelectionId)!;
    // Stable across activity sorting, even when the newest chat switches roots.
    for (const placement of ["local", "hosted"] as const) {
      const ids = bucket.filter(g => g.placement === placement).map(g => g.workspaceSelectionId).sort();
      ids.forEach((id, index) => {
        const place = linked.has(id) ? "Local + Cloud" : placement === "local" ? "Local" : "Cloud";
        result.set(id, { repository, location: ids.length === 1 ? place : place + " " + (index + 1) });
      });
    }
  }
  return result;
}
