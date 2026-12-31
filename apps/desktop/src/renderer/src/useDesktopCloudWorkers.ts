import { useCloudWorkers, type SpawnedChat } from "@legioncode/client-ui";
import type { DesktopLocalPeer } from "./useDesktopLocalPeer";
import type { Thread, ThreadId } from "@repo/platform-protocol";
import { useProjectNavigation } from "./DesktopProjectNavigation";

export interface ReportParent {
  thread: Pick<Thread, "id" | "userId" | "workspaceId">;
  client: Pick<import("@legioncode/sdk").AppServerClient, "replayLifecycleEvents">;
}

export function useDesktopCloudWorkers(
  location: "local" | "cloud", workspace: string | null, thread: ThreadId | null,
  enabled: boolean, input: string, write: (text: string) => void,
  reportLocal?: (text: string, requestId: string) => Promise<void>,
  selection?: import("@legioncode/sdk").CloudModel,
  localChats?: readonly SpawnedChat[],
  reportParent?: ReportParent,
) {
  const host = useDesktopWorkerHost(location, workspace, thread, enabled);
  return useCloudWorkers(input, write, host && location === "local" && reportLocal
    ? { ...host, reportLocal, reportParent } : host, selection, localChats);
}

export function useDesktopWorkerHost(
  location: "local" | "cloud", workspace: string | null, thread: ThreadId | null, enabled: boolean,
) {
  const { cloud, lists, open, location: current } = useProjectNavigation();
  const saved = cloud.sessions.selectedSession;
  const source = location === "local" ? thread && { kind: "local" as const, id: thread }
    : saved && { kind: "hosted" as const, id: saved.id };
  const workspaceId = location === "local"
    ? workspace && workspace === lists.selectedLocal ? lists.launchTargets.get(workspace) : undefined
    : saved?.workspaceId;
  return enabled && location === current && source &&
    cloud.metadataClient && cloud.accountId ? {
      client: cloud.metadataClient, owner: cloud.accountId, source, workspaceId,
      sessions: cloud.sessions.sessions,
      open: (id: string) => open("cloud", { kind: "thread", id }),
      refresh: () => cloud.sessions.refreshSessions("resume"),
      chooseProject: () => open("cloud", { kind: "picker" }),
    } : null;
}

export function useLocalChats(source: Thread | null, threads?: readonly Thread[],
  stop?: DesktopLocalPeer["stopChat"]): SpawnedChat[] {
  const { open } = useProjectNavigation();
  if (!source || source.status !== "active" || source.archivedAt || !threads) return [];
  return threads.flatMap(chat => {
    if (chat.parentThreadId !== source.id || chat.id === source.id || chat.status !== "active" || chat.archivedAt ||
        chat.workspaceId !== source.workspaceId || chat.userId !== source.userId) return [];
    const activity = chat.activity;
    const phase = activity && "outcome" in activity ?
      ({ completed: "Completed", failed: "Failed", stopped: "Stopped" })[activity.outcome] :
      activity?.blocking === "waiting_for_user_input" ? "Waiting for input" :
      activity?.blocking === "waiting_for_approval" ? "Waiting for approval" :
      chat.activeRunId || activity ? "Working" : "Idle";
    const run = chat.activeRunId;
    const turn = activity && "blocking" in activity ? activity.turnId : undefined;
    return [{ id: chat.id, title: chat.title, phase, harness: chat.activityContext?.harness, role: chat.activityContext?.role,
      stop: stop && run && turn ? { runId: run, interrupt: () => stop(chat.id, run, turn) } : undefined,
      createdAt: chat.createdAt, open: () => open("local", { kind: "thread", id: chat.id }) }];
  });
}
