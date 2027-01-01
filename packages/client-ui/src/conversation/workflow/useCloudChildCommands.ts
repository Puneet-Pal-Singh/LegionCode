import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppServerClient, ConversationScope, WorkflowDelegation } from "@legioncode/sdk";
import {
  InterruptSubagentParamsSchema, MessageSubagentParamsSchema, workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import type { Subagent } from "./SubagentWorkspace.js";

export type ChildOwner = {
  client: Pick<AppServerClient, "interruptSubagent" | "messageSubagent">;
  scope: ConversationScope;
  reports: readonly WorkflowDelegation[];
};

type CommandState = {
  draft: string;
  stopping?: "pending" | "error";
  delivery?: "pending" | "error" | "queued";
  messageId?: string;
};

function initial(scope: string) {
  return { scope, generation: Symbol(), entries: new Map<string, CommandState>() };
}

function commandKey(scope: ConversationScope, id: string, childTurnId: string) {
  return JSON.stringify([scope.runId, scope.runAttemptId, id, childTurnId]);
}

// Keep drafts above the panel. A late receipt belongs to the original workspace
// generation even if the user has left and reopened the same conversation.
export function useCloudChildCommands(workspace: string, owner?: ChildOwner, agent?: Subagent) {
  // The workspace includes the account and conversation. Transport ownership
  // disappears during recovery and only gates access to commands.
  const scope = workspace;
  const sending = useRef(new Map<symbol, Set<string>>());
  const [state, setState] = useState(() => initial(scope));
  const activeTarget = useRef<symbol | null>(null);
  const guard = useMemo(() => Symbol(), [owner, agent, state, scope]);
  useLayoutEffect(() => {
    activeTarget.current = guard;
    return () => { activeTarget.current = null; };
  }, [guard]);
  const stops = useRef(new Set<string>());
  if (state.scope !== scope) setState(initial(scope));
  const commands = useMemo(() => {
    if (state.scope !== scope) return;
    if (!owner || !agent?.delegationId || agent.localRoot || agent.report.attemptEnded ||
        owner.scope.threadId !== agent.threadId || agent.report.provider !== "native" ||
        !agent.report.childTurnId || !agent.report.cloudTask || agent.report.status !== "working" || agent.report.parentEnded ||
        owner.scope.turnId !== agent.turnId || owner.scope.runAttemptId !== agent.attemptId) return;

    // The visible activity slice may lag the command owner's live projection.
    const live = owner.reports.find(row => row.delegationId === agent.delegationId &&
      row.runAttemptId === agent.attemptId && row.childTurnId === agent.report.childTurnId);
    if (!live || live.provider !== "native" || !live.cloudTask || live.status !== "working" ||
        live.parentEnded || live.attemptEnded) return;
    const { client } = owner;
    const { id, delegationId } = agent;
    const key = commandKey(owner.scope, id, agent.report.childTurnId);
    const target = {
      childTurnId: agent.report.childTurnId,
      ...owner.scope, workspaceId: workspaceIdFromExternalId(owner.scope.workspaceId), delegationId,
    };
    const entry = state.entries.get(key) ?? { draft: "" };
    function update(change: Partial<CommandState>) {
      setState(last => {
        if (last.generation !== state.generation) return last;
        const entries = new Map(last.entries);
        entries.set(key, { draft: "", ...entries.get(key), ...change });
        return { ...last, entries };
      });
    }

    const receipts = live.inboxReceipts;
    const receipt = entry.messageId
      ? receipts?.find(item => item.messageId === entry.messageId)
      : entry.draft ? undefined : receipts?.filter(item => !item.messageId.startsWith("toolcall_")).at(-1);
    const delivery = entry.delivery === "pending" ? entry.delivery : receipt?.state ?? entry.delivery;
    const busy = entry.stopping === "pending" || delivery === "pending";
    return {
      id, ...entry, delivery, busy, draft: receipt && entry.delivery === "error" ? "" : entry.draft,
      edit(draft: string) {
        if (activeTarget.current === guard && !busy) update({ draft, delivery: undefined, messageId: undefined });
      },
      async send() {
        if (activeTarget.current !== guard || stops.current.has(key) || busy || sending.current.get(state.generation)?.has(key) || receipt || !entry.draft.trim()) return;
        const active = sending.current.get(state.generation) ?? new Set<string>();
        active.add(key);
        sending.current.set(state.generation, active);
        const messageId = entry.messageId ?? crypto.randomUUID();
        update({ delivery: "pending", messageId });
        try {
          await client.messageSubagent(MessageSubagentParamsSchema.parse({
            ...target, messageId, text: entry.draft,
          }));
          update({ delivery: "queued", draft: "", messageId });
        } catch {
          update({ delivery: "error" });
        } finally {
          active.delete(key);
          if (!active.size) sending.current.delete(state.generation);
        }
      },
      async stop() {
        if (activeTarget.current !== guard || entry.stopping === "pending" || stops.current.has(key)) return;
        stops.current.add(key);
        update({ stopping: "pending" });
        try {
          await client.interruptSubagent(InterruptSubagentParamsSchema.parse(target));
        } catch {
          update({ stopping: "error" });
        } finally {
          stops.current.delete(key);
        }
      },
    };
  }, [owner, agent, guard, state, scope]);
  // Selection can change while Stop is in flight. Only an active generation
  // can remain stopping. Acceptance alone does not establish interruption.
  const stopping = useMemo(() => {
    const pending = new Map<string, string>();
    if (!owner || state.scope !== scope || !state.entries.size) return;
    for (const report of owner.reports) {
      if (report.provider !== "native" || !report.cloudTask || !report.childTurnId ||
          report.status !== "working" || report.parentEnded || report.attemptEnded ||
          report.runAttemptId !== owner.scope.runAttemptId) continue;
      const id = JSON.stringify([owner.scope.turnId, report.runAttemptId, report.delegationId]);
      if (state.entries.get(commandKey(owner.scope, id, report.childTurnId))?.stopping === "pending")
        pending.set(id, report.childTurnId);
    }
    return pending.size ? { threadId: owner.scope.threadId, pending } : undefined;
  }, [owner, state, scope]);
  return { commands, stopping };
}
