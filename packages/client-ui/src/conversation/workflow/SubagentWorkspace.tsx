import { subagentState, subagentStates } from "@legioncode/sdk";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { ParentApprovals, useParentTarget, workerPermissions, type WorkerProjection } from "./ParentApproval.js";
import { ownsLinkedChat, useWorkerSelection, workerScope } from "./workerSelection.js";
import { StartedChatDirectory } from "../hosted/StartedChatDirectory.js";
import { ArtifactDirectory } from "../../workspace/SummaryArtifacts.js";
import { useCloudChildCommands, type ChildOwner } from "./useCloudChildCommands.js";
import type { AppServerClient, ConversationScope, LinkedChat, LinkedChatProvider, WorkflowDelegation } from "@legioncode/sdk";

export interface Subagent {
  id: string;
  name: string;
  report: Pick<WorkflowDelegation, "title" | "reportedModel" |
    "attemptEnded" | "inboxReceipts" | "reviewChild" |
    "childTurnId" | "parentDelegationId" | "reportedAgentRole" | "reportedAgentPath" | "reportedReasoningEffort" | "replies" | "sentMessages" | "cloudTask" | "cloudPreview" | "inspections" | "parentEnded" | "firstSequence" | "activity" | "activityTruncated" | "omittedReplies" | "undeliveredMessages" | "completedTasks" | "unsuccessfulTasks" | "retiredChildTurnIds"> & {
    status: WorkflowDelegation["status"] | "queued";
    provider: LinkedChatProvider;
    delivery?: { queued: number; applied: number; uncertain: number; cancelled: number };
    firstObservedAt?: string;
    lastObservedAt?: string;
  };
  chat?: LinkedChat & {
    id: string;
    location: "Local" | "Cloud";
    phase: string;
  };
  permissions?: ReturnType<typeof workerPermissions>;
  activeRequest?: "approval" | "user_input";
  threadId?: string;
  attemptId?: string;
  turnId?: string;
  delegationId?: string;
  workerId?: string;
  localRoot?: { threadId: string; turnId: string; runAttemptId: string };
  parentId?: string;
  localReplyReader?: {
    readWorkerReplies(...args: Parameters<AppServerClient["readWorkerReplies"]>): ReturnType<AppServerClient["readLocalWorkerReplies"]>;
  };
  reportUnconfirmed?: boolean;
  detail?: ReactNode;
  stop?: () => void;
  stopping?: boolean;
}

type Reader = Pick<AppServerClient, "readWorkerReplies">;
const ReplyReader = createContext<Reader | undefined>(undefined);
export const useWorkerReplyReader = () => useContext(ReplyReader);
const ReplyReaders = createContext<((reader: Reader) => () => void) | null>(null);
const ChildCommands = createContext<((owner: ChildOwner) => () => void) | null>(null);

export function useCloudChildOwner(client: ChildOwner["client"] & Reader, scope?: ConversationScope | null,
  reports?: readonly WorkflowDelegation[]) {
  const register = useContext(ChildCommands);
  const registerReader = useContext(ReplyReaders);
  // Hosted controls pass null after settlement. Local controls omit cloudScope.
  const hosted = scope !== undefined;
  useLayoutEffect(() => hosted ? registerReader?.(client) : undefined, [hosted, registerReader, client]);
  const { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } = scope ?? {};
  useLayoutEffect(() => {
    if (reports?.length && workspaceId && sessionId && threadId && turnId && runId && runAttemptId) {
      return register?.({ client, reports, scope: { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } });
    }
  }, [register, client, reports, workspaceId, sessionId, threadId, turnId, runId, runAttemptId]);
}

interface Directory {
  agents: readonly Subagent[];
  selected: string | null;
  request: number;
  open: (id: string | null) => void;
  back: () => void;
}

type Register = (agents: readonly Subagent[]) => () => void;
const Registrations = createContext<Register | null>(null);
const Commands = createContext<ReturnType<typeof useCloudChildCommands>["commands"]>(undefined);
type Stopping = ReturnType<typeof useCloudChildCommands>["stopping"];
const PendingStops = createContext<Stopping>(undefined);
function withStops(agents: readonly Subagent[], stopping: Stopping) {
  return stopping ? agents.map(agent =>
    !agent.localRoot && agent.threadId === stopping.threadId && agent.report.childTurnId &&
    stopping.pending.get(agent.id) === agent.report.childTurnId ? { ...agent, stopping: true } : agent) : agents;
}
export const useWorkerCommands = () => useContext(Commands);
const TabRequest = createContext({ scope: "", request: 0 });
export const useSubagentTabRequest = () => useContext(TabRequest);
const OpenWorker = createContext<Directory["open"] | null>(null);
export const useOpenWorker = () => useContext(OpenWorker);
const Workspace = createContext<Directory | null>(null);
export const useSubagentWorkspace = () => useContext(Workspace);

export function usePublishSubagents(agents?: readonly Subagent[]) {
  const register = useContext(Registrations);
  useLayoutEffect(() => {
    if (agents?.length) return register?.(agents);
  }, [register, agents]);
}

// Transcript replay can display the roster but cannot register a second directory.
export const NestedReports = createContext<readonly Subagent[] | null>(null);

export function useSubagents(projection: WorkerProjection, show: boolean) {
  const target = useParentTarget(projection);
  const { turnId, runtimeAttempt } = projection;
  const reports = show ? projection.delegations : undefined;
  const threadId = runtimeAttempt?.threadId;
  const agents = useMemo(() => {
    const counts = new Map<string, number>();
    return reports?.flatMap<Subagent>(report => {
      const id = report.reviewChild ? report.reviewWorkerId :
        JSON.stringify([turnId, report.runAttemptId, report.delegationId]);
      if (!id) return [];
      const path = report.reportedAgentPath?.split("/").at(-1);
      const title = report.reportedAgentNickname ?? (path ? path.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : report.title);
      const count = (counts.get(title) ?? 0) + 1;
      counts.set(title, count);
      const permissions = report.reviewChild ? [] : workerPermissions(projection, report, target);
      return {
        permissions, activeRequest: permissions.some(item => item.active) ? "approval" as const : undefined,
        threadId: runtimeAttempt?.runAttemptId === report.runAttemptId ? threadId : undefined,
        turnId, attemptId: report.runAttemptId, delegationId: report.reviewChild ? undefined : report.delegationId,
        id,
        name: count === 1 ? title : title + " " + count,
        report,
      };
    });
  }, [reports, runtimeAttempt, threadId, turnId, projection, target]);
  const nested = useContext(NestedReports);
  usePublishSubagents(nested ? undefined : agents);
  const stopping = useContext(PendingStops);
  return nested ?? (agents && withStops(agents, stopping));
}

// Register only mounted turn surfaces. Scope changes invalidate both selection
// and registrations before the new thread can paint.
export function SubagentWorkspace({ scope, show, children }: {
  scope: string;
  show: () => void;
  children: ReactNode;
}) {
  const [reader, setReader] = useState<{ scope: string; client: Reader }>();
  const registerReader = useCallback((next: Reader) => {
    const registration = { scope, client: next };
    setReader(registration);
    return () => setReader(last => last === registration ? undefined : last);
  }, [scope]);
  const [owner, setOwner] = useState<{ scope: string; value: ChildOwner }>();
  const registerOwner = useCallback((next: ChildOwner) => {
    const registration = { scope, value: next };
    setOwner(registration);
    return () => setOwner(last => last === registration ? undefined : last);
  }, [scope]);
  const [groups, setGroups] = useState(new Map<readonly Subagent[], string>());
  const register = useCallback<Register>(agents => {
    setGroups(previous => new Map(previous).set(agents, scope));
    return () => setGroups(previous => {
      const next = new Map(previous);
      next.delete(agents);
      return next;
    });
  }, [scope]);
  const binding = useMemo(() => workerScope(scope), [scope]);
  const agents = useMemo(() => {
    const unique = new Map<string, Subagent>();
    for (const [group, owner] of groups) {
      if (owner !== scope) continue;
      for (const agent of group) {
        const thread = agent.localRoot?.threadId ?? agent.threadId;
        if (thread && thread !== binding?.threadId) continue;
        if (agent.chat && !ownsLinkedChat(binding, agent.chat.binding)) continue;
        unique.set(agent.id, agent);
      }
    }
    return [...unique.values()].sort((a, b) =>
      subagentStates.indexOf(subagentState(a)) - subagentStates.indexOf(subagentState(b)) ||
      (Date.parse(b.report.lastObservedAt ?? "") || 0) - (Date.parse(a.report.lastObservedAt ?? "") || 0) || a.id.localeCompare(b.id));
  }, [scope, groups, binding]);
  // Local links lack the parent and child attempts needed to prove an
  // exact match. Keep transcript selection on the read-only generation.
  const { id, request, open } = useWorkerSelection(scope, agents, show);
  const active = owner?.scope === scope && owner.value.scope.workspaceId === binding?.workspaceId &&
    owner.value.scope.sessionId === binding?.source ? owner.value : undefined;
  const { commands, stopping } = useCloudChildCommands(scope, active, agents.find(agent => agent.id === id));
  const tab = useMemo(() => ({ scope, request }), [scope, request]);
  const value = useMemo<Directory>(() => ({
    open, selected: id, request, back: () => open(null),
    agents: withStops(agents, stopping),
  }), [agents, id, request, open, stopping]);
  return (
    <Registrations.Provider value={register}>
      <ChildCommands.Provider value={registerOwner}>
        <ReplyReaders.Provider value={registerReader}>
          <ReplyReader.Provider value={reader?.scope === scope ? reader.client : undefined}>
            <Commands.Provider value={commands}>
              <TabRequest.Provider value={tab}>
                <OpenWorker.Provider value={open}>
                  <Workspace.Provider value={value}>
                    <StartedChatDirectory scope={scope}>
                      <ParentApprovals scope={scope}>
                        <PendingStops.Provider value={stopping}>
                          <ArtifactDirectory scope={scope}>{children}</ArtifactDirectory>
                        </PendingStops.Provider>
                      </ParentApprovals>
                    </StartedChatDirectory>
                  </Workspace.Provider>
                </OpenWorker.Provider>
              </TabRequest.Provider>
            </Commands.Provider>
          </ReplyReader.Provider>
        </ReplyReaders.Provider>
      </ChildCommands.Provider>
    </Registrations.Provider>
  );
}
