import type { LinkedChatBinding } from "@legioncode/sdk";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { ProtocolTimestampSchema, ThreadIdSchema, UserIdSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import type { Subagent } from "./SubagentWorkspace.js";

const part = z.string().min(1);
const workspace = z.union([
  z.tuple([part, part, part, part]), // Web
  z.tuple([z.literal(true), part, part, part, part, part]), // Desktop hosted
  z.tuple([z.literal(true), part.nullable(), part.nullable(), UserIdSchema, WorkspaceIdSchema, ProtocolTimestampSchema, ThreadIdSchema]),
]);

export function workerScope(scope: string) {
  try {
    const parsed = workspace.safeParse(JSON.parse(scope));
    if (!parsed.success) return;
    const values = parsed.data;
    const [workspaceId, source, threadId] = values.slice(-3);
    if (typeof workspaceId !== "string" || typeof source !== "string" || typeof threadId !== "string") return;
    const localOwner = values.length === 7 ? values[3] : undefined;
    const cloudOwner = values.length === 4 ? values[0] : values[2];
    return { workspaceId, source, threadId, localOwner, cloudOwner, key: "lc.worker.v1:" + scope };
  } catch { /* An incomplete workspace has no persistent selection. */ }
}

export function ownsLinkedChat(scope: ReturnType<typeof workerScope>, chat: LinkedChatBinding) {
  if (!scope) return false;
  if (chat.location === "Local") {
    return chat.owner === scope.localOwner && chat.workspaceId === scope.workspaceId &&
      chat.parentThreadId === scope.threadId && chat.id !== scope.threadId;
  }
  const { source } = chat.dispatch;
  if (chat.owner !== scope.cloudOwner) return false;
  // A local parent may dispatch to a different Cloud workspace.
  return source.kind === "local" ? !!scope.localOwner && source.id === scope.threadId :
    !scope.localOwner && source.id === scope.source && chat.workspaceId === scope.workspaceId;
}

function initial(scope: string) {
  const key = workerScope(scope)?.key;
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
    setState(last => last.scope === scope ? { ...last, id, cached: null, request: last.request + 1 } : last);
    view.show();
  }, [scope]);
  useLayoutEffect(() => {
    if (state.cached && agents.some(agent => agent.id === state.cached &&
        (agent.localRoot || agent.threadId || agent.chat))) open(state.cached);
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
