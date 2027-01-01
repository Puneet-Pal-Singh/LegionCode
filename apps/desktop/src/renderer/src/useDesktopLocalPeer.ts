import type { LocalPeer } from "@legioncode/client-ui";
import { localLinkedChat, LocalTurnStartParamsSchema, projectConversationHistoryMessages, type AppServerClient } from "@legioncode/sdk";
import { isDeviceChat, type Thread, type TurnAdmission } from "@repo/platform-protocol";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import { stopLocalAdmission, assertDesktopAdmissionScope, readDesktopHistoryWindow, retryDesktopDelivery } from "./desktop-conversation-history";
import { assertReceiptMatchesPrompt } from "./useDesktopConversation";

function busy(thread: Thread) {
  return thread.activity ? "blocking" in thread.activity : thread.activeRunId !== null;
}

export interface DesktopLocalPeer extends LocalPeer {
  stopChat: (id: string, run: string, turn: string) => Promise<void>;
}

export type LocalLaunch = {
  localRole?: "explore";
  cloudRole?: "explore";
  draftTitle?: string;
  admission: TurnAdmission; launchOnly: boolean; local: string; cloud: string; owner: string; workspaceId: string; requestId: string;
};

/** Peers use the active grant, never the sidebar's cross-project metadata. */
export function useDesktopLocalPeer(
  client: AppServerClient, thread: Thread, grantedAt: string, environmentId: string | null, enabled: boolean,
  launch?: LocalLaunch, onThreadsChanged?: () => void, observeOnly = false,
): DesktopLocalPeer | undefined {
  const { open, location } = useProjectNavigation();
  const refresh = useRef(onThreadsChanged);
  refresh.current = onThreadsChanged;
  const navigate = useRef(open);
  navigate.current = open;
  const { id: sourceId, userId, workspaceId } = thread;
  const available = enabled && location === "local" && thread.status === "active";
  const owner = useMemo(() => ({ controller: null as AbortController | null }),
    [available, client, sourceId, userId, workspaceId, grantedAt, environmentId]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.controller = controller;
    return () => controller.abort();
  }, [owner]);
  return useMemo(() => {
    if (!available || !environmentId) return undefined;
    const signal = () => {
      if (!owner.controller || owner.controller.signal.aborted) throw new Error("The local conversation changed.");
      return owner.controller.signal;
    };
    const visible = new Set<string>();
    const peers = async () => {
      const current = signal();
      const rows = await client.listThreads();
      const grant = await client.getWorkspaceGrant();
      current.throwIfAborted();
      const active = rows.filter(row => row.userId === userId && row.workspaceId === workspaceId &&
        row.status === "active" && !row.archivedAt);
      if (grant?.readiness !== "ready" || grant.workspaceId !== workspaceId || grant.grantedAt !== grantedAt ||
          !active.some(row => row.id === sourceId)) throw new Error("Reopen the original local project.");
      visible.clear();
      const others = active.filter(row => row.id !== sourceId);
      for (const row of others) visible.add(row.id);
      return others;
    };
    const peer = async (id: string) => {
      const target = (await peers()).find(row => row.id === id);
      if (!target) throw new Error("Select another active chat in this local project.");
      return target;
    };
    return {
      sourceId, lifecycle: client,
      children: launch ? {
        turnId: launch.admission.turn.id, attemptId: launch.admission.runAttemptId,
        owner: launch.owner, workspaceId: launch.workspaceId, cloud: launch.cloud, cloudRole: launch.cloudRole,
        draftTitle: launch.draftTitle, ticket: launch, observeOnly, launchOnly: launch.launchOnly,
        refreshLocal: () => refresh.current?.(),
        async startLocal(cancel, beforeWrite) {
          const delivery = AbortSignal.any([signal(), cancel]);
          await peers();
          delivery.throwIfAborted();
          beforeWrite?.();
          const child = await client.createThread(undefined, { workspaceId, grantedAt },
            { parentThreadId: sourceId, requestId: launch.requestId });
          delivery.throwIfAborted();
          if (child.userId !== userId || child.workspaceId !== workspaceId || child.parentThreadId !== sourceId ||
              child.status !== "active" || child.archivedAt) throw new Error("Local child scope changed.");
          refresh.current?.();
          const threadId = child.id;
          const route = await client.readHarnessSelection({ environmentId, workspaceId, threadId, sessionId: threadId });
          if (route.environmentId !== environmentId || route.workspaceId !== workspaceId || route.threadId !== threadId ||
              route.sessionId !== threadId || route.selection !== null) throw new Error("The local chat route changed.");
          const { providerId, modelId, harnessSelection } = launch.admission.run;
          const selection = harnessSelection?.selection ?? null;
          if (selection && !isDeviceChat(selection)) throw new Error("Unsupported local chat route.");
          const explore = launch.localRole === "explore";
          const request = LocalTurnStartParamsSchema.parse({
            workspaceId, threadId, clientRequestId: (explore ? "local-child-explore-" : "local-child-") + launch.requestId,
            prompt: explore ? [
              launch.local,
              "Explore the workspace read-only. Trace relevant code paths and report concise findings with file and line references. Distinguish verified facts from gaps. Do not edit files or delegate.",
            ].join("\n\n") : launch.local,
            mode: "plan", productMode: "ask_always",
            expectedSelection: { providerId, modelId },
            harnessSelection: { environmentId, selectionRevision: route.revision, selection },
          });
          const receipt = await retryDesktopDelivery(client, child, null, request, delivery);
          assertDesktopAdmissionScope(receipt, child);
          assertReceiptMatchesPrompt(receipt, request);
          refresh.current?.();
          return { client, scope: { threadId, turnId: receipt.turn.id, runAttemptId: receipt.runAttemptId } };
        },
      } : undefined,
      list: async () => (await peers()).map(row => ({ id: row.id, title: row.title, busy: busy(row),
        parentThreadId: row.parentThreadId, linked: localLinkedChat(row) })),
      open(id) {
        signal();
        if (visible.has(id)) navigate.current("local", { kind: "thread", id });
      },
      async stopChat(id, run, turn) {
        const current = signal();
        try {
          const target = await peer(id);
          if (target.parentThreadId !== sourceId || target.activeRunId !== run) throw new Error("Chat run changed.");
          const page = await client.getThreadHistoryPage({
            workspaceId, threadId: target.id, latest: true, limit: 1, messageLimit: 1,
          }, current);
          const latest = page.admissions.at(-1);
          if (!latest || latest.run.id !== run || latest.turn.id !== turn) throw new Error("Chat turn changed.");
          assertDesktopAdmissionScope(latest, target);
          const live = await peer(id);
          if (live.parentThreadId !== sourceId || live.activeRunId !== run) throw new Error("Chat run changed.");
          current.throwIfAborted();
          await stopLocalAdmission(client, latest);
        } finally {
          if (!current.aborted) refresh.current?.();
        }
      },
      async read(id) {
        const target = await peer(id);
        const page = await readDesktopHistoryWindow(client, target, {
          workspaceId, threadId: target.id, latest: true, limit: 8, messageLimit: 24,
        }, null, signal());
        return projectConversationHistoryMessages(page.messages).flatMap(({ source: { role }, parts }) => {
          if (role !== "user" && role !== "assistant") return [];
          const text = parts.flatMap(part => part.kind === "text" && part.text ? [part.text] : []).join("\n");
          return text.trim() ? [{ role, text }] : [];
        });
      },
      async send(id, text, requestId, cancellation?: AbortSignal, beforeWrite?: () => void) {
        const delivery = cancellation ? AbortSignal.any([signal(), cancellation]) : signal();
        delivery.throwIfAborted();
        const prefix = "agent-report-" + sourceId + "-";
        if (!requestId.startsWith(prefix) || !/^[a-f0-9]{12}$/u.test(requestId.slice(prefix.length))) {
          throw new Error("The message does not belong to this chat.");
        }
        const target = await peer(id);
        const threadId = target.id;
        const [history, route] = await Promise.all([
          client.getThreadHistoryPage({ workspaceId, threadId, latest: true, limit: 1, messageLimit: 1 }, delivery),
          client.readHarnessSelection({ environmentId, workspaceId, threadId, sessionId: threadId }),
        ]);
        const latest = history.admissions.at(-1);
        if (!latest) throw new Error("Choose a chat with saved messages.");
        assertDesktopAdmissionScope(latest, target);
        if (route.environmentId !== environmentId || route.workspaceId !== workspaceId ||
            route.threadId !== threadId || route.sessionId !== threadId || route.selection !== null) {
          throw new Error("The receiving chat route changed.");
        }
        // CLI choices are per-send. Only reuse the recipient's last admitted route
        // while the same environment and selection revision still own the chat.
        const { harnessSelection, providerId, modelId } = latest.run;
        const selection = harnessSelection?.selection ?? null;
        if (selection && (!isDeviceChat(selection) || harnessSelection?.environmentId !== environmentId ||
            harnessSelection.selectionRevision !== route.revision || selection.harness !== providerId ||
            selection.modelId !== modelId)) throw new Error("Reopen the receiving chat and confirm its local agent.");
        const provider = selection ? { providerId, modelId } : await client.getProviderSelection();
        if (!provider) throw new Error("Connect a model for the receiving Native chat.");
        const request = LocalTurnStartParamsSchema.parse({
          workspaceId, threadId, clientRequestId: requestId, prompt: text, mode: "plan", productMode: "ask_always",
          expectedSelection: provider, harnessSelection: { environmentId, selectionRevision: route.revision, selection },
        });
        const fresh = await peer(id);
        if (latest.clientRequestId !== requestId && (busy(fresh) || fresh.lastTerminalTurnId !== latest.turn.id)) {
          throw new Error("Wait for the other chat to finish before messaging it.");
        }
        const receipt = await retryDesktopDelivery(client, fresh, latest, request, delivery, beforeWrite);
        assertDesktopAdmissionScope(receipt, fresh);
        assertReceiptMatchesPrompt(receipt, request);
        return { client, scope: { threadId, turnId: receipt.turn.id, runAttemptId: receipt.runAttemptId } };
      },
    } satisfies DesktopLocalPeer;
  }, [available, owner, client, sourceId, userId, workspaceId, grantedAt, environmentId, launch, observeOnly]);
}
