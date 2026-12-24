import { useCloudWorkers } from "@legioncode/client-ui";
import type { ThreadId } from "@repo/platform-protocol";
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
