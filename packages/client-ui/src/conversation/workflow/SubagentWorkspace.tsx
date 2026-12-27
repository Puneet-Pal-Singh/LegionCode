import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { WorkflowDelegation } from "@legioncode/sdk";
import { StartedChatDirectory } from "../hosted/StartedChatDirectory.js";
import { ArtifactDirectory } from "../../workspace/SummaryArtifacts.js";
export interface Subagent {
  id: string;
  name: string;
  report: WorkflowDelegation;
}

export interface Directory {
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

export function useSubagents(turnId: string, reports?: readonly WorkflowDelegation[]) {
  const register = useContext(Registrations);
  const agents = useMemo(() => {
    const counts = new Map<string, number>();
    return reports?.map(report => {
      const path = report.reportedAgentPath?.split("/").at(-1);
      const title = path ? path.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : report.title;
      const count = (counts.get(title) ?? 0) + 1;
      counts.set(title, count);
      return {
        id: JSON.stringify([turnId, report.runAttemptId, report.delegationId]),
        name: count === 1 ? title : title + " " + count,
        report,
      };
    });
  }, [reports, turnId]);
  useLayoutEffect(() => {
    if (agents?.length) return register?.(agents);
  }, [register, agents]);
  return agents;
}

// Register only mounted turn surfaces. Scope changes invalidate both selection
// and registrations before the new thread can paint.
export function SubagentWorkspace({ scope, show, children }: {
  scope: string;
  show: () => void;
  children: ReactNode;
}) {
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
      b.report.firstObservedAt.localeCompare(a.report.firstObservedAt));
  }, [scope, groups]);
  const value: Directory = {
    agents, selected: selection.id, request: selection.request,
    open(id) {
      setSelection(last => ({ scope, id, request: last.request + 1 }));
      show();
    },
    back() { setSelection(last => ({ ...last, id: null })); },
  };
  return (
    <Registrations.Provider value={register}>
      <Workspace.Provider value={value}>
        <StartedChatDirectory scope={scope}>
          <ArtifactDirectory scope={scope}>{children}</ArtifactDirectory>
        </StartedChatDirectory>
      </Workspace.Provider>
    </Registrations.Provider>
  );
}
