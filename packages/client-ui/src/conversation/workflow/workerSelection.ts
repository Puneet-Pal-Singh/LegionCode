import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import type { Subagent } from "./SubagentWorkspace.js";

const part = z.string().min(1);
const workspace = z.union([
  z.tuple([part, part, part, part]), // Web
  z.tuple([z.literal(true), part, part, part, part]), // Desktop
]);

function storageKey(scope: string) {
  try {
    if (workspace.safeParse(JSON.parse(scope)).success) return "lc.worker.v1:" + scope;
  } catch { /* An incomplete workspace has no persistent selection. */ }
}

function initial(scope: string) {
  const key = storageKey(scope);
  let cached: string | null = null;
  try {
    if (key) cached = sessionStorage.getItem(key);
  } catch { /* Storage may be disabled. */ }
  return { scope, key, cached, id: null as string | null, request: 0 };
}

// A cache hit can select only an existing registration. Never deserialize a
// command target or reconstruct a graph from browser storage.
export function useWorkerSelection(scope: string, agents: readonly Subagent[], show: () => void) {
  const [state, setState] = useState(() => initial(scope));
  if (state.scope !== scope) setState(initial(scope));
  const current = useRef({ scope, agents, show });
  useLayoutEffect(() => { current.current = { scope, agents, show }; }, [scope, agents, show]);
  const open = useCallback((id: string | null) => {
    const view = current.current;
    if (view.scope !== scope || (id !== null && !view.agents.some(agent => agent.id === id))) return;
    setState(last => ({ ...last, id, cached: null, request: last.request + 1 }));
    view.show();
  }, [scope]);
  useLayoutEffect(() => {
    if (state.cached && agents.some(agent => agent.id === state.cached)) open(state.cached);
  }, [state.cached, agents, open]);
  useLayoutEffect(() => {
    if (!state.key || !state.request) return;
    try {
      if (state.id) sessionStorage.setItem(state.key, state.id);
      else sessionStorage.removeItem(state.key);
    } catch { /* Navigation still works without the cache. */ }
  }, [state]);
  return { id: state.id, request: state.request, open };
}
