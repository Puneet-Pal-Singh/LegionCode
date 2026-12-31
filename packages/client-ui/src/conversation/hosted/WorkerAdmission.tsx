import { useEffect, useRef, useState, type ReactNode } from "react";
import { Cloud } from "lucide-react";
import { cloudDestination, ConversationScopeHttpError, RunIdSchema, type AppServerClient } from "@legioncode/sdk";
import { turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../actionStyles.js";
import { launchWorker, workerPrompt } from "./cloudDispatch.js";

interface Props {
  session?: HostedSession | null;
  owner?: string | null;
  client?: AppServerClient | null;
  refresh: (id: string) => Promise<void>;
  children: ReactNode;
}

// A worker row can outlive the tab that reserved it. Never turn it into a
// welcome composer or infer that work started just because a run exists.
export function WorkerAdmission({ client, owner, session, ...rest }: Props) {
  const dispatch = session?.dispatch;
  if (!session || !dispatch || session.archivedAt || session.lastTerminalTurnId ||
    session.status !== "idle" || session.waitingForInputTurnId) return rest.children;
  if (!client || !owner || owner !== session.userId || dispatch.owner !== owner ||
    !session.workspaceId || (session.activeRunId ?? session.latestRunId ?? dispatch.runId) !== dispatch.runId) {
    return <p role="alert" className="m-auto text-sm">Reconnect to the original Cloud project to open this worker.</p>;
  }
  return <AdmissionCheck key={dispatch.requestId} {...rest} client={client} owner={owner}
    session={session} workspaceId={session.workspaceId} dispatch={dispatch} />;
}

function AdmissionCheck({ client, owner, session, workspaceId, dispatch, refresh, children }:
  Pick<Props, "refresh" | "children"> & { client: AppServerClient; owner: string; session: HostedSession;
    workspaceId: string; dispatch: NonNullable<HostedSession["dispatch"]> }) {
  const [status, setStatus] = useState<"checking" | "missing" | "ready" | "unknown">("checking");
  const [revision, setRevision] = useState(0);
  const [assignment, setAssignment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const { id: sessionId, threadId } = session;
  const { runId } = dispatch;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = controller;
    setStatus("checking");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const scope = await client.getTurnScope({ sessionId, runId: RunIdSchema.parse(runId) }, signal);
        if (signal.aborted) return;
        if (scope) {
          setStatus(scope.turnId === turnIdFromRunId(runId, dispatch.requestId) &&
            scope.workspaceId === workspaceId && (!threadId || scope.threadId === threadId) ? "ready" : "unknown");
          return;
        }
      } catch (reason) {
        if (signal.aborted) return;
        if (!(reason instanceof ConversationScopeHttpError && reason.code === "TURN_ADMISSION_RECOVERY_REQUIRED")) {
          setStatus("unknown");
          return;
        }
      }
      setStatus("missing");
      timer = setTimeout(() => void check(), 10_000);
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, sessionId, runId, threadId, workspaceId, revision, dispatch.requestId]);

  async function resume() {
    const signal = lifetime.current?.signal;
    if (dispatch.review || sending || !assignment.trim() || !signal || signal.aborted) return;
    setSending(true);
    setError("");
    try {
      const project = await client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true });
      if (signal.aborted) return;
      const target = cloudDestination(project, dispatch.destination.environmentId ?? undefined);
      if (project.workspaceId !== workspaceId || project.repository.fullName !== session.repository ||
        target.repositoryId !== dispatch.destination.repositoryId || target.branch !== dispatch.destination.branch ||
        target.snapshotId !== dispatch.destination.snapshotId || target.environmentId !== dispatch.destination.environmentId ||
        target.authority !== dispatch.destination.authority || target.revision !== dispatch.destination.revision) {
        setError("The destination changed. Review a new assignment in the original chat.");
        return;
      }
      await launchWorker({ client, owner }, { project, dispatch, sessionId, prompt: workerPrompt(assignment, dispatch) },
        () => !signal.aborted);
      if (!signal.aborted) {
        setStatus("ready");
        void refresh(sessionId);
      }
    } catch {
      if (!signal.aborted) setError("Delivery is still unconfirmed. Check status before retrying.");
    } finally {
      setSending(false);
    }
  }

  if (status === "ready") return children;
  return <section className="m-auto max-h-full w-full max-w-lg overflow-y-auto p-6 text-sm text-zinc-300">
    <h2 className="mb-2 flex items-center gap-2 font-medium text-zinc-100"><Cloud size={17} />
      Cloud worker {dispatch.worker}</h2>
    <p className="mb-4 truncate text-xs text-zinc-400">{session.repository} · {dispatch.destination.branch}</p>
    <p role="status">{status === "checking" ? "Checking assignment…" : status === "unknown" ?
      "Couldn’t verify this worker’s status." : "This worker hasn’t received its assignment yet."}</p>
    {status === "missing" && dispatch.review && <p>Check the original review. This worker cannot accept a replacement assignment.</p>}
    {status === "missing" && !dispatch.review && <label className="mt-3 block">
      Recheck the original request or enter the assignment again for this checkout. Actions require approval.
      <textarea aria-label="Worker assignment" value={assignment} disabled={sending}
        onChange={event => setAssignment(event.target.value)} placeholder="Enter the original assignment"
        className="mt-3 block min-h-28 w-full rounded-xl border border-white/15 bg-white/5 p-3" />
    </label>}
    {error && <p role="alert" className="mt-2 text-amber-200">{error}</p>}
    {status !== "checking" && <div className="mt-4 flex flex-wrap justify-end gap-2">
      <button type="button" className={SECONDARY_BUTTON} disabled={sending}
        onClick={() => { setError(""); setRevision(n => n + 1); }}>Check status</button>
      {status === "missing" && !dispatch.review && <button type="button" className={PRIMARY_BUTTON}
        disabled={sending || !assignment.trim()} onClick={() => void resume()}>{sending ? "Sending…" : "Send assignment"}</button>}
    </div>}
  </section>;
}
