import {
  cloudDestination, executeCloudTurn, type CloudModel, type AppServerClient, type ConversationScope,
} from "@legioncode/sdk";
import {
  CloudDispatchSchema, createRunAttemptId, createTurnId, type HostedSession,
  type HostedWorkspaceConfiguration,
} from "@repo/platform-protocol";
type Dispatch = NonNullable<HostedSession["dispatch"]>;
export type CloudSource = Dispatch["source"];
export interface LocalPeer {
  lifecycle: Pick<AppServerClient, "replayLifecycleEvents">;
  sourceId: string;
  list: () => Promise<Array<{ id: string; title: string; busy: boolean }>>;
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

export type Proposal = Pick<Dispatch, "turnId" | "attemptId" | "proposalId">;
export function planWorkers(host: CloudHost, project: HostedWorkspaceConfiguration, instructions: string[], proposal?: Proposal) {
  if (project.workspaceId !== host.workspaceId || !instructions.length || instructions.length > 2 ||
    instructions.some(text => !text.trim()) || new Set(instructions.map(text => text.trim())).size !== instructions.length) {
    throw new Error("Confirm the project and give each worker its own assignment.");
  }
  const destination = cloudDestination(project);
  const turnId = proposal?.turnId ?? createTurnId();
  const attemptId = proposal?.attemptId ?? createRunAttemptId();
  return instructions.map((text, index) => {
    const sessionId: HostedSession["id"] = crypto.randomUUID();
    const dispatch = CloudDispatchSchema.parse({
      owner: host.owner, source: host.source, turnId, attemptId, destination, proposalId: proposal?.proposalId,
      requestId: crypto.randomUUID(), runId: "run_" + crypto.randomUUID().replaceAll("-", ""),
      worker: index + 1, permission: "ask_always",
    });
    const prompt = workerPrompt(text);
    return { sessionId, dispatch, prompt, project, ...(host.selection && { selection: host.selection }) };
  });
}

export function workerPrompt(text: string) {
  return [
    text.trim(), "",
    "Work only in this Cloud checkout. Follow the repository instructions and keep to your assigned scope.",
    "Keep the private task branch provided by the runtime. Do not switch branches or move HEAD.",
    "Do not push, publish, merge, deploy or delegate. Report the revision, changes, command results and any blockers.",
  ].join("\n");
}
export type CloudJob = ReturnType<typeof planWorkers>[number];

export async function launchWorker(host: Pick<CloudHost, "client" | "owner">, job: CloudJob, active: () => boolean) {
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
    session.workspaceId !== project.workspaceId || session.dispatch?.requestId !== requestId ||
    session.dispatch.runId !== runId) throw new Error("The server did not confirm this worker. Refresh before continuing.");
  await executeCloudTurn({
    client, session, owner, requestId, runId, prompt, active, selection: job.selection,
    first: { workspaceId: project.workspaceId, repositoryId: project.repository.id,
      providerRepoId: project.repository.providerRepoId, branch: dispatch.destination.branch },
  });
  return sessionId;
}
