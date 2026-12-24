import {
  cloudDestination, dispatchHostedConversationSubmission, interruptAndAwaitTerminal,
  RunIdSchema, submitConversationMessage, type AppServerClient, type ConversationScope,
} from "@legioncode/sdk";
import {
  CloudDispatchSchema, createRunAttemptId, createTurnId, type HostedSession,
  type HostedWorkspaceConfiguration,
} from "@repo/platform-protocol";
import {
  captureHostedNativeDraft, hostedConversationIdentity, hostedConversationScope,
  hostedLifecycleClient, hostedNativeRequest, hostedSubmissionClient,
} from "./hostedNativeConversation.js";

type Dispatch = NonNullable<HostedSession["dispatch"]>;
export type CloudSource = Dispatch["source"];
export interface CloudHost {
  client: AppServerClient;
  owner: string;
  source: CloudSource;
  workspaceId?: string | null;
  sessions: readonly HostedSession[];
  open: (id: string) => void;
  refresh: (id: string) => Promise<void>;
  chooseProject?: () => void;
}

// Only invoked on an explicit human Send. No history, retrieved content or
// attachment is inspected. Every match opens a review before any mutation.
export function cloudRequest(text: string): 1 | 2 | null {
  const value = text.trim();
  if (/^\/cloud(?:\s|$)/iu.test(value)) return 1;
  if (/[?"“”`\n]/u.test(value) || value.length > 500) return null;
  if (/^(?:please\s+)?(?:use|launch|start|run|spin up) (?:two|2) cloud (?:agents|workers)\b/iu.test(value)) return 2;
  return /^(?:please\s+)?(?:move|send|delegate|run|start|offload|build|use) (?:.{1,240} (?:in|on|to) )?(?:the |a |one )?(?:legioncode )?cloud\b/iu.test(value) &&
    !/^(?:please )?(?:move|send) (?:this(?: task| chat| conversation)?|it) to (?:the )?cloud[.!]?$/iu.test(value) ? 1 : null;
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
    return { sessionId, dispatch, prompt, project };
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
  const context = await client.getSessionWorkspaceContext(sessionId, runId);
  guard();
  const identity = hostedConversationIdentity({
    client, session, binding: { accountId: owner, target: "cloud", generation: 0 }, runId, enabled: true,
  });
  if (!identity.enabled || context.sessionId !== sessionId || context.workspaceId !== project.workspaceId ||
    context.repository?.id !== project.repository.id) throw new Error("The worker destination has changed.");
  const scopeFor = (value: unknown) => hostedConversationScope(identity, value, context);
  const lifecycleClient = hostedLifecycleClient(client, undefined, identity);
  const stop = async (_: unknown, scope: ConversationScope) => {
    guard();
    await interruptAndAwaitTerminal({ ...hostedLifecycleClient(client, scope, identity),
      interruptTurn: request => client.interruptTurn(request) }, scope, () => undefined);
  };
  let step = "resolve the worker model";
  const outcome = await submitConversationMessage({
    sessionId, runId, runScopeGeneration: 0, clientMessageId: requestId,
    intentKey: `explicit:${requestId}`, intentFingerprint: JSON.stringify([requestId, prompt]), lifecycleClient,
    isInvocationActive: active, isStopPending: () => false,
    onInactiveScopeAfterProviderResolution: () => undefined,
    onReservationCancelled: () => undefined, onAttemptAcquired: () => undefined,
    onReserved: active, interruptAcceptedTurn: stop,
    interruptUnconfirmedTurn: async (attempt, scope) => { await stop(attempt, scope); return true; },
    readAdmission: async (id, run, signal) => {
      const saved = await client.getTurnScope({ sessionId: id, runId: RunIdSchema.parse(run) }, signal);
      return saved && scopeFor(saved);
    },
    resolveProviderConfig: async () => {
      const { providerId, modelId } = await client.resolveProviderPreferences(runId, { sessionId });
      return captureHostedNativeDraft({ id: requestId, prompt, configuration: {
        providerId, modelId, mode: "build", productMode: dispatch.permission,
      }, firstTurnRepository: { workspaceId: project.workspaceId, repositoryId: project.repository.id,
        providerRepoId: project.repository.providerRepoId, branch: dispatch.destination.branch } });
    },
    reserveScope: async () => {
      guard();
      step = "reserve the worker turn";
      return scopeFor(await client.reserveTurnScope({ sessionId, runId, clientMessageId: requestId }));
    },
    dispatch: async ({ scope, attempt, config }) => {
      guard();
      step = "confirm delivery of the assignment";
      await dispatchHostedConversationSubmission({
        client: hostedSubmissionClient(client, guard), attempt,
        request: hostedNativeRequest(config, scope, context),
      });
    },
  });
  if (outcome.status !== "accepted") {
    const status = outcome.status === "unconfirmed" && outcome.message.match(/HTTP [45]\d\d\b/)?.[0];
    throw new Error(`Couldn’t ${step}${status ? " (" + status + ")" : ""}. Recheck to continue this same worker.`);
  }
  return sessionId;
}
