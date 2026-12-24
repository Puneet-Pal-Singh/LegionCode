import { useCloudWorkers } from "@legioncode/client-ui";
import { projectConversationHistoryMessages, type AppServerClient } from "@legioncode/sdk";
import { readDesktopHistoryWindow } from "./desktop-conversation-history";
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

export function useLocalChildren(thread: ThreadId | null, history?: {
  client: AppServerClient; parent: Thread; threads: readonly Thread[]; grantedAt: string;
}) {
  const { lists, open } = useProjectNavigation();
  if (!thread || !lists.chatParents.size) return [];
  const { pinned, workspaceGroups } = lists.model;
  return [...pinned, ...workspaceGroups.flatMap(group => group.threads)].flatMap(item => {
    const id = item.selectionId;
    if (lists.cloudSessions.has(id) || lists.chatParents.get(id) !== thread) return [];
    const child = history?.threads.find(row => row.id === id && row.parentThreadId === thread &&
      row.userId === history.parent.userId && row.workspaceId === history.parent.workspaceId &&
      row.status === "active" && !row.archivedAt);
    const readAnswer = history && child?.lastTerminalTurnId && !child.activeRunId ? async (signal: AbortSignal) => {
      const grant = await history.client.getWorkspaceGrant();
      signal.throwIfAborted();
      if (grant?.readiness !== "ready" || grant.grantedAt !== history.grantedAt ||
          grant.workspaceId !== child.workspaceId) throw new Error("Project access changed.");
      const page = await readDesktopHistoryWindow(history.client, child, {
        workspaceId: child.workspaceId, threadId: child.id, latest: true, limit: 1, messageLimit: 24,
      }, null, signal);
      if (page.admissions.length !== 1 || page.admissions[0]?.turn.id !== child.lastTerminalTurnId) return;
      const reply = projectConversationHistoryMessages(page.messages).reverse()
        .find(row => row.source.role === "assistant" && row.parts.some(part => part.kind === "text"));
      return reply?.parts.flatMap(part => part.kind === "text" && part.text ? [part.text] : []).join("\n");
    } : undefined;
    return [{ id, title: item.title, updatedAt: item.updatedAt, readAnswer,
      answerKey: readAnswer && JSON.stringify([history?.grantedAt, child?.lastTerminalTurnId]),
      status: item.activityRun?.needsInput ? "waiting_for_input" : item.displayStatus,
      open: () => open("local", { kind: "thread", id }) }];
  });
}
