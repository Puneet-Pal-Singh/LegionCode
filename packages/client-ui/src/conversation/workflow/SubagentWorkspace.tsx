import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { InterruptSubagentParamsSchema, workspaceIdFromExternalId } from "@repo/platform-protocol";
import type { AppServerClient, ConversationScope, WorkflowDelegation } from "@legioncode/sdk";

export interface Subagent {
  id: string;
  name: string;
  report: Pick<WorkflowDelegation, "title" | "provider" | "status" | "reportedModel" |
    "reportedAgentPath" | "reportedReasoningEffort" | "replies" | "cloudTask" | "inspections" | "parentEnded" | "omittedReplies"> & {
    firstObservedAt?: string;
    lastObservedAt?: string;
  };
  attemptId?: string;
  turnId?: string;
  delegationId?: string;
  detail?: ReactNode;
  stop?: () => void;
  stopping?: boolean;
}

type ChildOwner = {
  client: Pick<AppServerClient, "interruptSubagent">;
  scope: ConversationScope;
};
const ChildCommands = createContext<((owner: ChildOwner) => () => void) | null>(null);

export function useCloudChildOwner(client: ChildOwner["client"], scope?: ConversationScope | null) {
  const register = useContext(ChildCommands);
  const { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } = scope ?? {};
  useLayoutEffect(() => {
    if (workspaceId && sessionId && threadId && turnId && runId && runAttemptId) {
      return register?.({ client, scope: { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } });
    }
  }, [register, client, workspaceId, sessionId, threadId, turnId, runId, runAttemptId]);
}

interface Directory {
  stopCloud?: (agent: Subagent) => Promise<void>;
  commandTurn?: string;
  commandAttempt?: string;
  stops: ReadonlyMap<string, "pending" | "error">;
  agents: readonly Subagent[];
  selected: string | null;
  request: number;
  open: (id: string | null) => void;
  back: () => void;
}

type Register = (agents: readonly Subagent[]) => () => void;
const Registrations = createContext<Register | null>(null);
const Workspace = createContext<Directory | null>(null);
export const useSubagentWorkspace = () => useContext(Workspace);

export function usePublishSubagents(agents?: readonly Subagent[]) {
  const register = useContext(Registrations);
  useLayoutEffect(() => {
    if (agents?.length) return register?.(agents);
  }, [register, agents]);
}

export function useSubagents(turnId: string, reports?: readonly WorkflowDelegation[]) {
  const agents = useMemo(() => {
    const counts = new Map<string, number>();
    return reports?.map(report => {
      const path = report.reportedAgentPath?.split("/").at(-1);
      const title = path ? path.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : report.title;
      const count = (counts.get(title) ?? 0) + 1;
      counts.set(title, count);
      return {
        turnId, attemptId: report.runAttemptId, delegationId: report.delegationId,
        id: JSON.stringify([turnId, report.runAttemptId, report.delegationId]),
        name: count === 1 ? title : title + " " + count,
        report,
      };
    });
  }, [reports, turnId]);
  usePublishSubagents(agents);
  return agents;
}

// Register only mounted turn surfaces. Scope changes invalidate both selection
// and registrations before the new thread can paint.
export function SubagentWorkspace({ scope, show, children }: {
  scope: string;
  show: () => void;
  children: ReactNode;
}) {
  const [owner, setOwner] = useState<ChildOwner>();
  const registerOwner = useCallback((next: ChildOwner) => {
    setOwner(next);
    return () => setOwner(last => last === next ? undefined : last);
  }, []);
  const [groups, setGroups] = useState(new Map<readonly Subagent[], string>());
  const [selection, setSelection] = useState({ scope, id: null as string | null, request: 0 });
  if (selection.scope !== scope) setSelection({ scope, id: null, request: 0 });
  const register = useCallback<Register>(agents => {
    setGroups(previous => new Map(previous).set(agents, scope));
    return () => setGroups(previous => {
      const next = new Map(previous);
      next.delete(agents);
      return next;
    });
  }, [scope]);
  const agents = useMemo(() => {
    const unique = new Map<string, Subagent>();
    for (const [group, owner] of groups) {
      if (owner !== scope) continue;
      for (const agent of group) unique.set(agent.id, agent);
    }
    return [...unique.values()].sort((a, b) =>
      Number(b.report.status === "working") - Number(a.report.status === "working") ||
      (b.report.firstObservedAt ?? "").localeCompare(a.report.firstObservedAt ?? ""));
  }, [scope, groups]);
  // Keep command state outside the detail view. Switching tabs or workers
  // must not make a pending request appear available for resubmission.
  const commandScope = JSON.stringify([scope, owner?.scope.turnId, owner?.scope.runAttemptId]);
  const [commands, setCommands] = useState({
    scope: commandScope, stops: new Map<string, "pending" | "error">(),
  });
  if (commands.scope !== commandScope) setCommands({ scope: commandScope, stops: new Map() });
  const value: Directory = {
    commandTurn: owner?.scope.turnId, commandAttempt: owner?.scope.runAttemptId,
    stops: commands.stops,
    stopCloud: owner ? async agent => {
      const { workspaceId, sessionId, threadId, runId, turnId, runAttemptId } = owner.scope;
      if (turnId !== agent.turnId || runAttemptId !== agent.attemptId ||
          !agent.report.cloudTask || agent.report.status !== "working" ||
          commands.stops.get(agent.id) === "pending") return;
      const update = (state: "pending" | "error") => setCommands(last => last.scope === commandScope
        ? { ...last, stops: new Map(last.stops).set(agent.id, state) } : last);
      update("pending");
      try {
        await owner.client.interruptSubagent(InterruptSubagentParamsSchema.parse({
          workspaceId: workspaceIdFromExternalId(workspaceId), sessionId, threadId, runId,
          turnId, runAttemptId, delegationId: agent.delegationId,
        }));
      } catch {
        update("error");
      }
    } : undefined,
    agents, selected: selection.id, request: selection.request,
    open(id) {
      setSelection(last => ({ scope, id, request: last.request + 1 }));
      show();
    },
    back() { setSelection(last => ({ ...last, id: null })); },
  };
  return (
    <Registrations.Provider value={register}>
      <ChildCommands.Provider value={registerOwner}>
        <Workspace.Provider value={value}>{children}</Workspace.Provider>
      </ChildCommands.Provider>
    </Registrations.Provider>
  );
}
