import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

export interface Subagent {
  id: string;
  title: string;
  status: "working" | "completed" | "failed" | "interrupted" | "unknown";
  started?: string;
  ended?: string;
  model?: string | null;
  effort?: string;
  detail: ReactNode;
  stop?: () => void;
  stopping?: boolean;
}

interface Directory {
  agents: readonly Subagent[];
  groupSize: (key: string) => number;
  selected: string | null;
  request: number;
  open: (id: string | null) => void;
  back: () => void;
}

type Publish = (key: string, group: readonly Subagent[]) => () => void;
const Registrations = createContext<Publish | null>(null);
const Workspace = createContext<Directory | null>(null);

export const useSubagentWorkspace = () => useContext(Workspace);

export function usePublishSubagents(key: string, group: readonly Subagent[]) {
  const publish = useContext(Registrations);
  useLayoutEffect(() => {
    if (group.length) return publish?.(key, group);
  }, [publish, key, group]);
}

// The header and the sidebar consume the exact groups rendered by this thread.
// Opening the panel never starts a second graph poller or another child run.
export function SubagentWorkspace({ scope, show, children }: {
  scope: string;
  show: () => void;
  children: ReactNode;
}) {
  const [groups, setGroups] = useState(new Map<string, { scope: string; group: readonly Subagent[] }>());
  const [selection, setSelection] = useState({ scope, id: null as string | null, request: 0 });
  if (selection.scope !== scope) setSelection({ scope, id: null, request: 0 });
  const publish = useCallback<Publish>((key, group) => {
    const registration = { scope, group };
    setGroups((prior) => new Map(prior).set(key, registration));
    return () => setGroups((prior) => {
      if (prior.get(key) !== registration) return prior;
      const next = new Map(prior);
      next.delete(key);
      return next;
    });
  }, [scope]);
  const agents = useMemo(() => {
    const unique = new Map<string, Subagent>();
    for (const registration of groups.values()) {
      if (registration.scope !== scope) continue;
      for (const agent of registration.group) unique.set(agent.id, agent);
    }
    return [...unique.values()].sort((a, b) =>
      (b.ended ?? b.started ?? "").localeCompare(a.ended ?? a.started ?? ""),
    );
  }, [scope, groups]);
  const value = useMemo<Directory>(() => ({
    agents,
    groupSize(key) {
      const entry = groups.get(key);
      return entry?.scope === scope ? entry.group.length : 0;
    },
    selected: selection.id,
    request: selection.request,
    open(id) {
      setSelection((last) => ({ scope, id, request: last.request + 1 }));
      show();
    },
    back() { setSelection((last) => ({ ...last, id: null })); },
  }), [agents, groups, scope, selection, show]);
  return (
    <Registrations.Provider value={publish}>
      <Workspace.Provider value={value}>{children}</Workspace.Provider>
    </Registrations.Provider>
  );
}
