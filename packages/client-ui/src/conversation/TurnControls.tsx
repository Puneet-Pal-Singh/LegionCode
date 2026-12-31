import type { AppServerClient, ConversationScope, LifecycleProjection } from "@legioncode/sdk";
import { useParentControls } from "./workflow/ParentApproval.js";
import { useCloudChildOwner } from "./workflow/SubagentWorkspace.js";
import {
  TurnPermissionsParamsSchema, workspaceIdFromExternalId,
  type TurnPermissionsResult, type ProductMode,
} from "@repo/platform-protocol";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { ChatComposerPermissionControl } from "./ChatComposerStatusControls.js";

type Scope = Pick<ConversationScope, "workspaceId" | "threadId" | "runId" | "turnId" | "runAttemptId">
  & { sessionId?: string };
type Owner = { client: Pick<AppServerClient, "turnPermissions">; scope: Scope };
const Controls = createContext<Owner | null>(null);

export function TurnControls({ client, scope, projection, cloudScope, children }: {
  client: Owner["client"] & Pick<AppServerClient, "interruptSubagent" | "messageSubagent" | "readWorkerReplies">;
  cloudScope?: ConversationScope | null;
  scope?: Scope | null;
  projection?: LifecycleProjection | null;
  children: ReactNode;
}) {
  const attempt = projection?.runtimeAttempt;
  const verified = cloudScope && projection && !projection.terminal && !projection.recovery &&
    projection.turnId === cloudScope.turnId && attempt && attempt.threadId === cloudScope.threadId &&
    attempt.runAttemptId === cloudScope.runAttemptId;
  useCloudChildOwner(client, verified ? cloudScope : cloudScope === undefined ? undefined : null, projection?.delegations);
  const parent = useParentControls(verified ? projection : cloudScope === undefined ? undefined : null);
  // Cloud replay can expose the reservation before the kernel accepts live
  // permission reads. Keep the locked composer mode until execution begins.
  const ready = projection === undefined || (projection && projection.turnId === scope?.turnId &&
    !projection.terminal && (projection.items.length > 0 || projection.pendingApproval));
  const owner = useMemo(() => scope && ready ? { client, scope } : null, [client, scope, ready]);
  return <Controls.Provider value={owner}>
    <div className="contents" ref={parent}>{children}</div>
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
    {saving && pendingIcon}
  </div>;
}
