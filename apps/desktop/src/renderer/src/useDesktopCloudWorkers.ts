import { useCloudWorkers } from "@legioncode/client-ui";
import type { Thread, ThreadId } from "@repo/platform-protocol";
import { useProjectNavigation } from "./DesktopProjectNavigation";

export function useDesktopCloudWorkers(
  location: "local" | "cloud", workspace: string | null, thread: ThreadId | null,
  enabled: boolean, input: string, write: (text: string) => void,
  reportLocal?: (text: string, requestId: string) => Promise<void>,
  selection?: import("@legioncode/sdk").CloudModel,
) {
  const host = useDesktopWorkerHost(location, workspace, thread, enabled);
  return useCloudWorkers(input, write, host && location === "local" && reportLocal
    ? { ...host, reportLocal } : host, selection);
}

export function useDesktopWorkerHost(
  location: "local" | "cloud", workspace: string | null, thread: ThreadId | null, enabled: boolean,
) {
  const { cloud, lists, open, location: current } = useProjectNavigation();
  const saved = cloud.sessions.selectedSession;
  const source = location === "local" ? thread && { kind: "local" as const, id: thread }
    : saved && { kind: "hosted" as const, id: saved.id };
  const workspaceId = location === "local" ? workspace && lists.localToCloud.get(workspace) : saved?.workspaceId;
  return enabled && location === current && source &&
    cloud.metadataClient && cloud.accountId ? {
      client: cloud.metadataClient, owner: cloud.accountId, source, workspaceId,
      sessions: cloud.sessions.sessions,
      open: (id: string) => open("cloud", { kind: "thread", id }),
      refresh: () => cloud.sessions.refreshSessions("resume"),
      chooseProject: () => open("cloud", { kind: "picker" }),
    } : null;
}

export function useLocalChats(source: Thread | null, threads?: readonly Thread[]) {
  const { open } = useProjectNavigation();
  if (!source || source.status !== "active" || source.archivedAt || !threads) return [];
  return threads.flatMap(chat => {
    if (chat.parentThreadId !== source.id || chat.id === source.id || chat.status !== "active" || chat.archivedAt ||
        chat.workspaceId !== source.workspaceId || chat.userId !== source.userId) return [];
    const activity = chat.activity;
    const status = activity && "outcome" in activity ? activity.outcome :
      activity?.blocking === "waiting_for_user_input" ? "waiting_for_input" :
      activity?.blocking === "waiting_for_approval" ? "waiting_for_approval" :
      chat.activeRunId || activity ? "running" : "idle";
    return [{ id: chat.id, title: chat.title, status, harness: chat.activityContext?.harness,
      createdAt: chat.createdAt, open: () => open("local", { kind: "thread", id: chat.id }) }];
  });
}
