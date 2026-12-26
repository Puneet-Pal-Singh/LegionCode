import { useCloudChildOwner } from "./workflow/SubagentWorkspace.js";
import type { AppServerClient, ConversationScope } from "@legioncode/sdk";
import {
  TurnPermissionsParamsSchema, workspaceIdFromExternalId,
  type TurnPermissionsResult, type ProductMode,
} from "@repo/platform-protocol";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { ChatComposerPermissionControl } from "./ChatComposerStatusControls.js";

type Scope = Pick<ConversationScope, "workspaceId" | "threadId" | "runId" | "turnId" | "runAttemptId">
  & { sessionId?: string };
type Owner = { client: Pick<AppServerClient, "turnPermissions">; scope: Scope };
const Controls = createContext<{
  owner: Owner | null;
  dock: HTMLDivElement | null;
  setDock: (node: HTMLDivElement | null) => void;
} | null>(null);

export function TurnControls({ client, scope, cloudScope, children }: {
  client: Owner["client"] & Pick<AppServerClient, "interruptSubagent" | "messageSubagent">;
  cloudScope?: ConversationScope | null;
  scope?: Scope | null;
  children: ReactNode;
}) {
  useCloudChildOwner(client, cloudScope);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  return <Controls.Provider value={{ owner: scope ? { client, scope } : null, dock, setDock }}>
    {children}
  </Controls.Provider>;
}

export function useTurnControls() {
  return useContext(Controls);
}

// Keyed by the attempt, never by an approval or a draft. The runtime remains
// authoritative even if a second window changes mode or a write times out.
export function LivePermissionControl({ owner, availableModes }: {
  owner: Owner;
  availableModes?: readonly ProductMode[];
}) {
  const [state, setState] = useState<TurnPermissionsResult>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef(false);
  const current = useRef(owner);
  current.current = owner;
  const sync = async (change?: { mode: ProductMode; expectedRevision: number }) => {
    if (pending.current) return;
    pending.current = true;
    if (change) setSaving(true);
    try {
      const { scope, client } = current.current;
      const { sessionId, runId, threadId, turnId, runAttemptId } = scope;
      const result = await client.turnPermissions(TurnPermissionsParamsSchema.parse({
        workspaceId: workspaceIdFromExternalId(scope.workspaceId),
        sessionId, runId, threadId, turnId, runAttemptId, change,
      }));
      setState(result);
      setError(false);
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void sync(); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  if (error) return <button type="button" className="text-xs text-amber-400 hover:underline"
    title="Could not confirm the current permissions. Check again." onClick={() => void sync()}>
    Refresh permissions
  </button>;
  const pendingIcon = <LoaderCircle aria-label="Updating permissions" role="status" size={14}
    className="text-zinc-400 motion-safe:animate-spin" />;
  if (!state) return pendingIcon;
  return <div className="flex min-w-0 items-center gap-1"
    title="Applies to upcoming actions in this turn only. Pending requests still need a decision.">
    <ChatComposerPermissionControl value={state.mode} availableModes={availableModes}
      environmentKind={owner.scope.sessionId ? "hosted" : "local"} disabled={saving}
      onChange={mode => { if (mode !== state.mode) void sync({ mode, expectedRevision: state.revision }); }} />
    {saving ? pendingIcon : <span className="text-xs text-zinc-400">This turn</span>}
  </div>;
}
