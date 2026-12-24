import type { DeviceAgentRequest, ThreadSidebarProps } from "@legioncode/client-ui";
import { projectSidebarTerminalTurn, type ThreadSidebarThreadInput } from "@legioncode/sdk";
import type { LocalWorkspaceGrant, LocalWorkspaceProject, Thread } from "@repo/platform-protocol";
import { useLayoutEffect, useMemo, useState } from "react";
import { DesktopProjectSidebar, useProjectNavigation } from "./DesktopProjectNavigation";
import type { LocalProjects } from "./desktop-project-sidebar-model";

const emptyProjects: readonly LocalWorkspaceProject[] = [];

export interface DesktopSidebarProps extends Pick<ThreadSidebarProps,
  "localMachineName" | "visible" | "onSelect" | "onCreate" | "onCreateInSection" | "onAddWorkspace" | "onRenameSession" |
  "onPin" | "onUnpin" | "onArchive" | "onUnarchive" | "onClose" |
  "onOpenSettings" | "onRemoveWorkspace" | "canManageWorkspace" |
  "threadMutationUnavailableReason" | "onActivityReview"
> {
  onOpenDeviceAgent: (request: DeviceAgentRequest) => void;
  workspace: LocalWorkspaceGrant | null;
  projects?: readonly LocalWorkspaceProject[];
  threads: readonly Thread[];
  selectedThreadId: Thread["id"] | null;
  loadState: "loading" | "ready";
  reconnecting: boolean;
  /** Optional presentation supplied by canonical SDK replay/read receipts. */
  threadPresentation?: ReadonlyMap<Thread["id"], Pick<ThreadSidebarThreadInput, "displayStatus" | "isUnread">>;
}

/** Local data/command adapter; Web and Desktop render the same sidebar source. */
export function DesktopSidebar({
  workspace,
  projects = emptyProjects,
  threads,
  selectedThreadId,
  loadState,
  reconnecting,
  threadPresentation,
  ...actions
}: DesktopSidebarProps): React.JSX.Element {
  const { setLocal, location } = useProjectNavigation();
  const [seen, setSeen] = useState(loadSeenTurns);
  const notification = location === "local" && loadState === "ready" && !reconnecting
    ? notificationTurn(threads.find(thread => thread.id === selectedThreadId)) : null;
  function markSeen(turn: string) {
    setSeen(previous => {
      const next = new Set([...previous, turn].slice(-1024));
      try { localStorage.setItem(seenKey, JSON.stringify([...next])); }
      catch { console.warn("Local chat notifications will reset on restart."); }
      return next;
    });
  }
  useLayoutEffect(() => {
    if (!notification || seen.has(notification)) return;
    const acknowledge = () => {
      if (document.hidden) return;
      markSeen(notification);
    };
    acknowledge();
    document.addEventListener("visibilitychange", acknowledge);
    return () => document.removeEventListener("visibilitychange", acknowledge);
  }, [notification, seen]);
  const local = useMemo<LocalProjects>(() => {
    const repositories = new Map<string, string>();
    for (const project of projects) {
      if (project.association === "known" && project.githubRepository)
        repositories.set(project.workspaceId, project.githubRepository);
    }
    if (workspace) {
      if (workspace.readiness === "ready" && workspace.githubRepository)
        repositories.set(workspace.workspaceId, workspace.githubRepository);
      else repositories.delete(workspace.workspaceId);
    }
    const byId = new Map(threads.map(thread => [thread.id, thread]));
    const localParents = new Map<string, string>();
    for (const child of threads) {
      const parent = child.parentThreadId && byId.get(child.parentThreadId);
      if (parent && !parent.parentThreadId && parent.userId === child.userId &&
          parent.workspaceId === child.workspaceId && parent.status === "active" && child.status === "active") {
        localParents.set(child.id, parent.id);
      }
    }
    return {
      repositories,
      localParents,
      selectedWorkspace: workspace?.workspaceId ?? null,
      state: { status: loadState },
      workspaces: [
        ...projects.map((project) => ({
          workspaceId: project.workspaceId,
          label: project.displayName ?? "Unlinked local folder",
          placement: "local" as const,
        })),
        ...(workspace && !projects.some((project) => project.workspaceId === workspace.workspaceId) ? [{
          workspaceId: workspace.workspaceId, label: workspace.displayName, placement: "local" as const,
        }] : []),
      ],
      threads: threads.map((thread) => ({
        selectionId: thread.id,
        threadId: thread.id,
        workspaceId: thread.workspaceId,
        title: thread.title,
        updatedAt: thread.updatedAt,
        pinnedAt: thread.pinnedAt,
        archivedAt: thread.archivedAt,
        displayStatus: threadPresentation?.get(thread.id)?.displayStatus ?? activityStatus(thread.activity),
        isUnread: threadPresentation?.get(thread.id)?.isUnread ?? Boolean(
          thread.activity && notificationTurn(thread) && !seen.has(thread.activity.turnId)),
        activityContext: thread.activityContext,
        activityReview: thread.activityReview,
        activityRun: thread.activity && (
          "outcome" in thread.activity
            ? projectSidebarTerminalTurn(thread.activity)
            : { id: thread.activity.turnId, needsInput: thread.activity.blocking === "waiting_for_user_input" }
        ),
      })),
      selectedSelectionId: selectedThreadId,
    };
  }, [loadState, workspace, projects, threads, selectedThreadId, threadPresentation, seen]);
  // Keep the account-scoped sidebar projection during a runtime restart.
  // Workspace grants and actions still come from the live controller.
  useLayoutEffect(() => {
    if (!reconnecting) setLocal(local);
  }, [local, reconnecting, setLocal]);
  useLayoutEffect(() => () => setLocal(null), [setLocal]);

  return (
    <DesktopProjectSidebar location="local" {...actions}
      onMarkRead={id => {
        const turn = notificationTurn(threads.find(thread => thread.id === id));
        if (turn) markSeen(turn);
      }}
      pullRequestUnavailableReason="Pull request status is unavailable."
    />
  );
}

function activityStatus(activity: Thread["activity"]): ThreadSidebarThreadInput["displayStatus"] {
  if (!activity) return "idle";
  if ("outcome" in activity) return activity.outcome === "stopped" ? "paused" : activity.outcome;
  return activity.blocking === "waiting_for_approval" ? "waiting_for_approval" : "running";
}

function notificationTurn(thread?: Thread) {
  const activity = thread?.activity;
  if (!activity || !("outcome" in activity)) return null;
  return activity.outcome === "failed" || (thread.parentThreadId && activity.outcome === "completed")
    ? activity.turnId : null;
}

// Keep existing acknowledgements when adding child completion notifications.
const seenKey = "legioncode.desktop.seenFailureTurns";
function loadSeenTurns(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(seenKey) ?? "[]");
    if (Array.isArray(stored)) return new Set(stored.slice(-1024).filter(id => typeof id === "string"));
  } catch { console.warn("Could not load local chat notifications."); }
  return new Set();
}
