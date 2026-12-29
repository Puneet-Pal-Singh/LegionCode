import { useState } from "react";
import type { AppServerClient, ConversationScope } from "@legioncode/sdk";
import {
  InterruptSubagentParamsSchema, MessageSubagentParamsSchema, workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import type { Subagent } from "./SubagentWorkspace.js";

export type ChildOwner = {
  client: Pick<AppServerClient, "interruptSubagent" | "messageSubagent">;
  scope: ConversationScope;
};

type CommandState = {
  draft: string;
  stopping?: "pending" | "error";
  delivery?: "pending" | "error" | "accepted";
  messageId?: string;
};

function initial(scope: string) {
  return { scope, generation: Symbol(), entries: new Map<string, CommandState>() };
}

// Keep drafts above the panel. A late receipt belongs to the original workspace
// generation even if the user has left and reopened the same conversation.
export function useCloudChildCommands(workspace: string, owner?: ChildOwner, agent?: Subagent) {
  // The workspace includes the account and conversation. Transport ownership
  // disappears during recovery and only gates access to commands.
  const scope = workspace;
  const [state, setState] = useState(() => initial(scope));
  if (state.scope !== scope) {
    setState(initial(scope));
    return;
  }
  if (!owner || !agent?.delegationId || agent.report.provider !== "native" ||
      !agent.report.childTurnId || !agent.report.cloudTask || agent.report.status !== "working" || agent.report.parentEnded ||
      owner.scope.turnId !== agent.turnId || owner.scope.runAttemptId !== agent.attemptId) return;

  const { client } = owner;
  const { id, delegationId } = agent;
  const key = JSON.stringify([owner.scope.runId, owner.scope.runAttemptId, id, agent.report.childTurnId]);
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

  const busy = entry.stopping === "pending" || entry.delivery === "pending";
  return {
    id, ...entry, busy,
    edit(draft: string) {
      if (!busy) update({ draft, delivery: undefined, messageId: undefined });
    },
    async send() {
      if (busy || !entry.draft.trim()) return;
      const messageId = entry.messageId ?? crypto.randomUUID();
      update({ delivery: "pending", messageId });
      try {
        await client.messageSubagent(MessageSubagentParamsSchema.parse({
          ...target, messageId, text: entry.draft,
        }));
        update({ delivery: "accepted", draft: "", messageId: undefined });
      } catch {
        update({ delivery: "error" });
      }
    },
    async stop() {
      if (entry.stopping === "pending") return;
      update({ stopping: "pending" });
      try {
        await client.interruptSubagent(InterruptSubagentParamsSchema.parse(target));
      } catch {
        update({ stopping: "error" });
      }
    },
  };
}
