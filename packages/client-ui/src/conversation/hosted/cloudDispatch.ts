import {
  executeCloudTurn, type CloudModel, type AppServerClient, type ConversationScope, type CloudWorkerJob,
} from "@legioncode/sdk";
import { CloudDispatchSchema, runIdFromTurnId, turnIdFromRunId, type HostedSession } from "@repo/platform-protocol";
export {
  planCloudWorkers as planWorkers, cloudWorkerPrompt as workerPrompt, type CloudProposal as Proposal, type CloudWorkerJob as CloudJob,
} from "@legioncode/sdk";

type Dispatch = NonNullable<HostedSession["dispatch"]>;
export type CloudSource = Dispatch["source"];
export interface LocalPeer {
  lifecycle: Pick<AppServerClient, "replayLifecycleEvents">;
  sourceId: string;
  children?: {
    turnId: string;
    attemptId: string;
    owner: string;
    workspaceId: string;
    cloud: string;
    draftTitle?: string;
    cloudRole?: "explore";
    launchOnly: boolean;
    ticket: object;
    observeOnly?: boolean;
    startLocal: (signal: AbortSignal) => ReturnType<LocalPeer["send"]>;
    refreshLocal: () => void;
  };
  list: () => Promise<Array<{ id: string; title: string; busy: boolean; parentThreadId?: string }>>;
  read: (id: string) => Promise<Array<{ role: string; text: string }>>;
  send: (id: string, text: string, requestId: string, signal?: AbortSignal) => Promise<{
    client: Pick<AppServerClient, "replayLifecycleEvents">;
    scope: Pick<ConversationScope, "threadId" | "turnId" | "runAttemptId">;
  }>;
  open: (id: string) => void;
}

export interface CloudHost {
  selection?: CloudModel;
  reportIds?: ReadonlyMap<string, string>;
  localPeer?: LocalPeer;
  client: AppServerClient;
  owner: string;
  source: CloudSource;
  workspaceId?: string | null;
  sessions: readonly HostedSession[];
  open: (id: string) => void;
  refresh: (id: string) => Promise<void>;
  chooseProject?: () => void;
  reportLocal?: (text: string, requestId: string) => Promise<void>;
}

export async function admitWorker(host: Pick<CloudHost, "client" | "owner">, job: CloudWorkerJob, active: () => boolean) {
  const { client, owner } = host;
  const { dispatch, sessionId, prompt, project } = job;
  const { runId, requestId } = dispatch;
  const guard = () => {
    if (!active() || owner !== dispatch.owner) throw new Error("Reconnect to the original Cloud account to check delivery.");
  };
  guard();
  const session = await client.createSession({
    sessionId, runId, dispatch, destination: dispatch.destination, mode: "build",
    title: "Cloud worker " + dispatch.worker,
    repository: project.repository.fullName, workspaceId: project.workspaceId,
  });
  guard();
  if (session.id !== sessionId || session.userId !== owner || session.archivedAt ||
    session.workspaceId !== project.workspaceId || session.repository !== project.repository.fullName ||
    JSON.stringify(CloudDispatchSchema.parse(session.dispatch)) !== JSON.stringify(CloudDispatchSchema.parse(dispatch))) throw new Error("The server did not confirm this worker. Refresh before continuing.");
  const scope = await executeCloudTurn({
    client, session, owner, requestId, runId, prompt, active, selection: job.selection,
    first: { workspaceId: project.workspaceId, repositoryId: project.repository.id,
      providerRepoId: project.repository.providerRepoId, branch: dispatch.destination.branch },
  });
  if (scope.turnId !== turnIdFromRunId(runId, requestId))
    throw new Error("The worker receipt belongs to another turn.");
  return scope;
}

// Recovery is read-only. A reserved session can exist without a persisted prompt.
export async function confirmedWorkers(host: CloudHost, sessions: readonly HostedSession[]) {
  const ids = new Set<string>();
  await Promise.allSettled(sessions.map(async session => {
    const dispatch = session.dispatch;
    if (!dispatch || session.userId !== host.owner || dispatch.owner !== host.owner ||
        session.workspaceId !== host.workspaceId || dispatch.source.kind !== host.source.kind ||
        dispatch.source.id !== host.source.id) return;
    const scope = await host.client.getTurnScope({ sessionId: session.id, runId: dispatch.runId });
    if (scope && scope.workspaceId === host.workspaceId && (!session.threadId || scope.threadId === session.threadId) &&
        scope.turnId === turnIdFromRunId(dispatch.runId, dispatch.requestId)) ids.add(session.id);
  }));
  return ids;
}

export async function launchWorker(host: Pick<CloudHost, "client" | "owner">, job: CloudWorkerJob, active: () => boolean) {
  return (await admitWorker(host, job, active)).sessionId;
}

export function cloudChildren(host: CloudHost) {
  return host.sessions.filter(s => !s.archivedAt && s.userId === host.owner &&
    s.workspaceId === host.workspaceId && s.dispatch?.owner === host.owner &&
    s.dispatch.source.kind === host.source.kind && s.dispatch.source.id === host.source.id);
}

// A user stop pauses the session queue, but ends the current turn.
export function pausedWorkerLabel(session: HostedSession) {
  const terminal = session.lastTerminalTurn;
  if (!session.activeRunId && !session.waitingForInputTurnId && terminal?.outcome === "stopped" &&
      terminal.turnId === session.lastTerminalTurnId && session.latestRunId) {
    try {
      if (runIdFromTurnId(terminal.turnId) === session.latestRunId) return "Stopped";
    } catch { /* Older turn IDs can lack the run segment. Keep the session status. */ }
  }
  return "Paused";
}

export function workerTitle(session: HostedSession) {
  const fallback = "Worker " + session.dispatch?.worker;
  return session.titleSource === "preview" ? fallback : session.title || fallback;
}
