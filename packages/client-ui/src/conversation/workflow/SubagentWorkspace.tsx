import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { StartedChatDirectory } from "../hosted/StartedChatDirectory.js";
import { ArtifactDirectory } from "../../workspace/SummaryArtifacts.js";
import { useCloudChildCommands, type ChildOwner } from "./useCloudChildCommands.js";
import type { AppServerClient, ConversationScope, WorkflowDelegation } from "@legioncode/sdk";

export interface Subagent {
  id: string;
  name: string;
  report: Pick<WorkflowDelegation, "title" | "provider" | "status" | "reportedModel" |
    "attemptEnded" | "inboxReceipts" |
    "childTurnId" | "parentDelegationId" | "reportedAgentRole" | "reportedAgentPath" | "reportedReasoningEffort" | "replies" | "sentMessages" | "cloudTask" | "cloudPreview" | "inspections" | "parentEnded" | "firstSequence" | "activity" | "activityTruncated" | "omittedReplies" | "undeliveredMessages" | "completedTasks" | "unsuccessfulTasks" | "retiredChildTurnIds"> & {
    firstObservedAt?: string;
    lastObservedAt?: string;
  };
  activeRequest?: "approval" | "user_input";
  attemptId?: string;
  turnId?: string;
  delegationId?: string;
  workerId?: string;
  localTurns?: readonly string[];
  localReplyReader?: {
    readWorkerReplies(...args: Parameters<AppServerClient["readWorkerReplies"]>): ReturnType<AppServerClient["readLocalWorkerReplies"]>;
  };
  replyPreview?: string;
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

export function useCloudChildOwner(client: ChildOwner["client"] & Reader, scope?: ConversationScope | null) {
  const register = useContext(ChildCommands);
  const registerReader = useContext(ReplyReaders);
  // Hosted controls pass null after settlement. Local controls omit cloudScope.
  const hosted = scope !== undefined;
  useLayoutEffect(() => hosted ? registerReader?.(client) : undefined, [hosted, registerReader, client]);
  const { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } = scope ?? {};
  useLayoutEffect(() => {
    if (workspaceId && sessionId && threadId && turnId && runId && runAttemptId) {
      return register?.({ client, scope: { workspaceId, sessionId, threadId, turnId, runId, runAttemptId } });
    }
  }, [register, client, workspaceId, sessionId, threadId, turnId, runId, runAttemptId]);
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
const Commands = createContext<ReturnType<typeof useCloudChildCommands>>(undefined);
export const useWorkerCommands = () => useContext(Commands);
const TabRequest = createContext(0);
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

// A replayed local turn belongs to its graph even after the inspector closes.
export const NestedReports = createContext<((turn: string, agents: readonly Subagent[]) => void) | null>(null);

export function useSubagents(turnId: string, reports?: readonly WorkflowDelegation[]) {
  const agents = useMemo(() => {
    const counts = new Map<string, number>();
    return reports?.map(report => {
      const path = report.reportedAgentPath?.split("/").at(-1);
      const title = report.reportedAgentNickname ?? (path ? path.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : report.title);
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
  const capture = useContext(NestedReports);
  useLayoutEffect(() => {
    if (agents?.length) capture?.(turnId, agents);
  }, [capture, turnId, agents]);
  usePublishSubagents(capture ? undefined : agents);
  return agents;
}

// Register only mounted turn surfaces. Scope changes invalidate both selection
// and registrations before the new thread can paint.
export function SubagentWorkspace({ scope, show, children }: {
  scope: string;
  show: () => void;
  children: ReactNode;
}) {
  const [reader, setReader] = useState<Reader>();
  const registerReader = useCallback((next: Reader) => {
    setReader(next);
    return () => setReader(last => last === next ? undefined : last);
  }, []);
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
      (b.report.lastObservedAt ?? "").localeCompare(a.report.lastObservedAt ?? "") || a.id.localeCompare(b.id));
  }, [scope, groups]);
  const commands = useCloudChildCommands(scope, owner, agents.find(agent => agent.id === selection.id));
  const showPanel = useRef(show);
  useLayoutEffect(() => { showPanel.current = show; }, [show]);
  const open = useCallback<Directory["open"]>(id => {
    setSelection(last => ({ scope, id, request: last.request + 1 }));
    showPanel.current();
  }, [scope]);
  const value = useMemo<Directory>(() => ({
    open,
    agents, selected: selection.id, request: selection.request,
    back() { setSelection(last => ({ ...last, id: null })); },
  }), [agents, selection, open]);
  return (
    <Registrations.Provider value={register}>
      <ChildCommands.Provider value={registerOwner}>
        <ReplyReaders.Provider value={registerReader}>
          <ReplyReader.Provider value={reader}>
            <Commands.Provider value={commands}>
              <TabRequest.Provider value={selection.request}>
                <OpenWorker.Provider value={open}>
                  <Workspace.Provider value={value}>
                    <StartedChatDirectory scope={scope}>
                      <ArtifactDirectory scope={scope}>{children}</ArtifactDirectory>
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
