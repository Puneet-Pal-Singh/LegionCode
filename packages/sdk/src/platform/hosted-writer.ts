import {
  AppServerEnvironmentIdSchema, HarnessTeamTargetSchema, HostedWriterSchema, RunIdSchema,
  type HarnessNextSelection, type HarnessSelectionResponse, type HarnessTeamTarget,
  type HostedSession, type HostedWriter,
} from "@repo/platform-protocol";
import { z } from "zod";
import { AppServerClientError, type AppServerClient } from "./app-server-client.js";
import { AppServerTransportError } from "./app-server-http-transport.js";
import { forgetWriter, pendingWriters, rememberWriter, writerBinding, type WriterMarker } from "./hosted-writer-recovery.js";
import { sameConversationScope, type ConversationScope } from "./conversation-scope.js";

export class HostedWriterError extends Error {
  override readonly name = "HostedWriterError";
}

const linkSchema = z.object({
  parentSessionId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  childSessionId: z.string().uuid(),
});
type Link = z.infer<typeof linkSchema>;
const nativeTarget = z.object({
  harness: z.literal("native"),
  credentialId: z.string().uuid(),
  admissionId: z.string().uuid(),
  providerId: z.string().trim().min(1).max(256),
  modelId: z.string().trim().min(1).max(256),
  label: z.string().trim().min(1).max(120),
}).strict();
const launchSchema = linkSchema.extend({
  environmentId: AppServerEnvironmentIdSchema,
  branch: z.string().trim().min(1).optional(),
  target: z.union([HarnessTeamTargetSchema, nativeTarget]),
  prompt: z.string().refine(value => !!value.trim()),
}).strict();

function requireWriter(condition: unknown, message: string): asserts condition {
  if (!condition) throw new HostedWriterError(message);
}

function sameTarget(a: HostedWriter["target"] | null, b: HostedWriter["target"]) {
  if (a?.harness === "native" || b.harness === "native")
    return a?.harness === "native" && b.harness === "native" &&
      a.providerId === b.providerId && a.modelId === b.modelId;
  return a?.harness === b.harness && a.instanceId === b.instanceId &&
    a.connectionId === b.connectionId && a.modelId === b.modelId;
}

function parentOf(sessions: HostedSession[], link: Link) {
  const parent = sessions.find(item => item.id === link.parentSessionId);
  requireWriter(parent && !parent.archivedAt && parent.workspaceId === link.workspaceId &&
    parent.repository && parent.id.toLowerCase() !== link.childSessionId.toLowerCase(),
  "Open the original session in its active repository project.");
  return parent;
}

function verifyChild(parent: HostedSession, child: HostedSession | undefined, link: Link,
  writer?: HostedWriter): asserts child is HostedSession {
  requireWriter(child && child.id === link.childSessionId && child.userId === parent.userId &&
    !child.archivedAt && child.workspaceId === link.workspaceId && child.repository === parent.repository &&
    child.taskId !== parent.taskId && (!child.threadId || child.threadId !== parent.threadId) &&
    child.writer?.parentSessionId === parent.id &&
    (!writer || (child.writer.label === writer.label && sameTarget(child.writer.target, writer.target) &&
      child.mode === "build" && child.status === "idle" && !child.activeRunId && !child.latestRunId &&
      !child.lastTerminalTurnId && !child.lastTerminalTurn)),
  "The writer session changed or is already in use. Refresh sessions before continuing.");
}

async function projectFor(client: AppServerClient, session: HostedSession, signal?: AbortSignal, runId?: string) {
  const context = await client.getSessionWorkspaceContext(session.id, runId, signal);
  const { repository, selectedBranch } = context;
  requireWriter(context.sessionId === session.id && context.workspaceId === session.workspaceId &&
    context.threadId === session.threadId && context.workspaceStatus === "active" &&
    repository && repository.fullName === session.repository &&
    repository.fullName === repository.owner + "/" + repository.name && selectedBranch && selectedBranch.trim(),
  "Refresh the project and select an active repository branch.");
  return { repository, selectedBranch, runBranch: context.runBranch };
}

async function checkTarget(client: AppServerClient, placement: { workspaceId: string; environmentId: string },
  target: HarnessNextSelection, accountRevision: string | undefined) {
  const { instanceId, connectionId } = target;
  const { instances } = await client.getHarnessStatus(placement);
  requireWriter(instances.some(item => item.workspaceId === placement.workspaceId &&
    item.environmentId === placement.environmentId && item.instanceId === instanceId &&
    item.connectionId === connectionId && item.harness === target.harness && item.state === "ready" &&
    item.runtimeVersion && item.protocolVersion && item.capabilities.approvals),
  "Choose a ready repository agent that supports approval requests.");
  const models = await client.getHarnessModels({ ...placement, instanceId, connectionId });
  requireWriter(!!accountRevision && models.accountRevision === accountRevision &&
    models.workspaceId === placement.workspaceId && models.environmentId === placement.environmentId &&
    models.instanceId === instanceId && models.connectionId === connectionId && models.availability === "available" &&
    models.models.some(model => model.id === target.modelId),
  "Refresh the agent and choose an available model.");
}

async function connectedAccount(client: AppServerClient, parent: HostedSession, providerId: string) {
  // Before admission there is no owned run. Setup reads use the current workspace.
  const accounts = (await client.listProviderCredentials()).filter(item =>
    item.providerId === providerId && item.status === "connected" && !item.deletedAt);
  const account = accounts[0];
  requireWriter(accounts.length === 1 && account && account.admissionId && account.userId === parent.userId &&
    account.workspaceId === parent.workspaceId, "Select the project and connect one workspace account for this provider.");
  return account;
}

async function checkProvider(client: AppServerClient, parent: HostedSession,
  { providerId, modelId, credentialId, admissionId }: z.infer<typeof nativeTarget>) {
  const account = await connectedAccount(client, parent, providerId);
  requireWriter(account.credentialId === credentialId && account.admissionId === admissionId, "The connected account changed. Choose your model again.");
  // Resolution can echo an override even when the model is absent from discovery.
  const unavailable = "Refresh the workspace provider and choose an available model.";
  const visited = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await client.getProviderModels(providerId, undefined, { view: "all", surface: "picker", limit: 200, cursor });
    requireWriter(page.providerId === providerId && page.metadata.status === "available", unavailable);
    if (page.models.some(model => model.providerId === providerId && model.id === modelId &&
      model.availability === "available")) break;
    cursor = page.page.nextCursor;
    requireWriter(page.page.hasMore && cursor && !visited.has(cursor), unavailable);
    visited.add(cursor);
  }
  const resolved = await client.resolveProviderPreferences(undefined, { providerId, modelId });
  requireWriter(resolved.providerId === providerId && resolved.modelId === modelId &&
    resolved.credentialId === account.credentialId, "Review the workspace provider and model before launching.");
}

type Preparation = {
  request: string;
  userId: string;
  selectedBranch: string;
  branch: string;
  commandId: string;
  identity?: Awaited<ReturnType<AppServerClient["reserveTurnScope"]>>;
  sent?: boolean;
};
const preparations = new WeakMap<AppServerClient, Map<string, Preparation>>();
const launching = new Set<string>();
const uncertain = "Writer submission is unconfirmed. Check the child session before launching again.";

const recoverySchema = linkSchema.omit({ childSessionId: true }).extend({
  environmentId: AppServerEnvironmentIdSchema,
}).strict();
type Placement = z.infer<typeof recoverySchema>;

async function checkPrincipal(client: AppServerClient, parent: HostedSession, environmentId: string) {
  const handshake = await client.initialize();
  const { workspaces } = await client.listHostedWorkspaces();
  const owned = workspaces.filter(item => item.workspace.id === parent.workspaceId);
  const entry = owned[0];
  requireWriter(handshake.environment === "hosted" && handshake.environmentId === environmentId &&
    owned.length === 1 && entry && entry.workspace.status === "active" &&
    entry.workspace.userId === parent.userId && entry.repository.fullName === parent.repository &&
    entry.repository.id && entry.repository.id === entry.workspace.repoId,
  "The signed-in account, environment or project changed. Reopen the original project.");
  return entry.repository.id;
}

function bindingFor(parent: HostedSession, child: HostedSession, environmentId: string,
  repositoryId: string, selectedBranch: string, branch: string, admissionId: string | null) {
  requireWriter(child.writer, uncertain);
  const { target } = child.writer;
  return writerBinding([parent.userId, parent.workspaceId, environmentId, repositoryId, selectedBranch,
    branch, parent.id, parent.taskId, parent.threadId, child.id, child.taskId, child.threadId,
    target.harness, target.modelId, ...(target.harness === "native"
      ? [target.providerId, admissionId] : [target.instanceId, target.connectionId])]);
}

function writerRunId(id: string) {
  return RunIdSchema.parse("run_" + id.toLowerCase().replaceAll("-", ""));
}

// A reservation, an idle child or an empty replay cannot prove delivery.
// Brain only returns turn/scope for an owned, durably admitted run.
async function reconcile(client: AppServerClient, placement: Placement, marker: WriterMarker,
  sessions: HostedSession[], signal?: AbortSignal) {
  const { sessionId, threadId, turnId, runAttemptId } = marker;
  const { environmentId, workspaceId } = placement;
  const link = { ...placement, childSessionId: sessionId };
  const parent = parentOf(sessions, link);
  const child = sessions.find(row => row.id === sessionId);
  verifyChild(parent, child, link);
  requireWriter(child.writer && child.threadId === threadId && marker.parentSessionId === parent.id, uncertain);
  const runId = writerRunId(sessionId);
  const scope = { workspaceId, sessionId, runId, threadId, turnId, runAttemptId };
  const admitted = await client.getTurnScope({ sessionId, runId }, signal);
  requireWriter(admitted && !admitted.revisionOfTurnId && !admitted.continuationOfTurnId &&
    sameConversationScope(scope, { ...admitted, sessionId, runId }), uncertain);
  const project = await projectFor(client, child, signal, runId);
  const repositoryId = await checkPrincipal(client, parent, environmentId);
  requireWriter(project.repository.id === repositoryId && project.runBranch, uncertain);
  const target = child.writer.target;
  const selection = await client.readHarnessSelection({ workspaceId, environmentId, sessionId, threadId });
  requireWriter(selection.workspaceId === workspaceId && selection.environmentId === environmentId &&
    selection.sessionId === sessionId && selection.threadId === threadId &&
    (target.harness === "native" ? selection.revision === 0 && selection.selection === null
      : selection.revision === 1 && sameTarget(selection.selection, target)), uncertain);
  if (target.harness !== "native") {
    const { instances } = await client.getHarnessStatus({ workspaceId, environmentId });
    requireWriter(instances.some(item => item.workspaceId === workspaceId && item.environmentId === environmentId &&
      item.harness === target.harness && item.instanceId === target.instanceId &&
      item.connectionId === target.connectionId), uncertain);
  }
  const account = target.harness === "native" ? await connectedAccount(client, parent, target.providerId) : null;
  requireWriter(marker.binding === await bindingFor(parent, child, environmentId, repositoryId,
    project.selectedBranch, project.runBranch, account?.admissionId ?? null), uncertain);
  return { session: child, scope, account, project };
}

async function recover(client: AppServerClient, input: Placement, signal?: AbortSignal) {
  const parsed = recoverySchema.safeParse(input);
  requireWriter(parsed.success, uncertain);
  try {
    const markers = await pendingWriters(parsed.data.parentSessionId);
    if (!markers.length) return [];
    const sessions = await client.listSessions({ includeActivity: true });
    const results = [];
    for (const marker of markers) {
      if (launching.has(marker.sessionId.toLowerCase())) continue;
      const { session, scope } = await reconcile(client, parsed.data, marker, sessions, signal);
      requireWriter(!signal?.aborted, uncertain);
      results.push({ session, scope });
    }
    for (const result of results) {
      requireWriter(!signal?.aborted, uncertain);
      await forgetWriter(result.session.id);
      preparations.get(client)?.delete(result.session.id.toLowerCase());
    }
    return results;
  } catch {
    throw new HostedWriterError(uncertain);
  }
}

export const launchHostedWriter = Object.assign(launch, { recover });

async function launch(client: AppServerClient,
  input: Link & { branch?: string; environmentId: string; target: HarnessTeamTarget | z.infer<typeof nativeTarget>; prompt: string },
  signal?: AbortSignal,
): Promise<{ session: HostedSession; scope: ConversationScope }> {
  const parsed = launchSchema.safeParse(input);
  requireWriter(parsed.success, "Check the project, agent and writer prompt.");
  const link = parsed.data;
  const { childSessionId: sessionId, workspaceId, environmentId, parentSessionId, target, prompt } = link;
  requireWriter(target.harness === "native" || !target.publicFree, "Public reviews cannot write to a repository.");
  const { harness, modelId, label } = target;
  const route = target.harness === "native" ? { harness, providerId: target.providerId, modelId }
    : { harness, instanceId: target.instanceId, connectionId: target.connectionId, modelId };
  const metadata = HostedWriterSchema.safeParse({ parentSessionId, label, target: route });
  requireWriter(metadata.success, "Choose an agent with a valid writer label.");
  const writer = metadata.data;
  const key = sessionId.toLowerCase();
  requireWriter(!launching.has(key), "This writer is already launching. Check its session.");
  const pending = preparations.get(client) ?? new Map<string, Preparation>();
  preparations.set(client, pending);
  const prior = pending.get(key);
  const request = JSON.stringify(link);
  requireWriter(!prior || prior.request === request, "Retry the original writer assignment without changes.");
  const runId = writerRunId(key);
  const clientMessageId = "writer_" + key;
  launching.add(key);
  let dispatched = false;
  // Some Desktop transports have no request timeout. Race each step, including
  // reservation and reconciliation, so a late result cannot restart the launch.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      expired = true;
      reject(new HostedWriterError(dispatched || prior?.sent
        ? uncertain : "Writer preparation timed out. Check the child chat and retry this assignment."));
    }, 60_000);
  });
  const bounded = <T>(step: Promise<T>) => Promise.race([step, timeout]);
  const checkOwner = () => requireWriter(!signal?.aborted, "Writer launch cancelled. Refresh sessions.");
  try {
    checkOwner();
    const sessions = await bounded(client.listSessions({ includeActivity: true }));
    const parent = parentOf(sessions, link);
    const placement = { workspaceId, environmentId };
    const repositoryId = await bounded(checkPrincipal(client, parent, environmentId));
    const markers = await bounded(pendingWriters(parentSessionId).catch(() => {
      throw new HostedWriterError("Writer recovery storage is unavailable. Check browser storage before launching.");
    }));
    const marker = markers.find(row => row.sessionId === sessionId);
    if (marker) {
      const { session, scope, account, project } = await bounded(reconcile(client,
        { ...placement, parentSessionId }, marker, sessions, signal).catch(() => { throw new HostedWriterError(uncertain); }));
      requireWriter(session.writer?.label === label && sameTarget(session.writer.target, writer.target) &&
        (target.harness !== "native" || (account?.credentialId === target.credentialId &&
          account.admissionId === target.admissionId)) && (link.branch ?? project.selectedBranch) === project.runBranch, uncertain);
      const history = await bounded(client.getConversationHistoryPage({ session: sessionId, limit: 1 }, signal));
      requireWriter(history.messages.some(row => row.role === "user" &&
        row.id === clientMessageId && row.content === prompt), uncertain);
      checkOwner();
      await bounded(forgetWriter(sessionId));
      pending.delete(key);
      return { session, scope };
    }
    requireWriter(!prior?.sent, uncertain);
    // A restarted planner creates fresh IDs. Resolve older submissions first,
    // never treating them as receipts for this new draft.
    if (markers.some(row => !launching.has(row.sessionId.toLowerCase()))) {
      await bounded(recover(client, { ...placement, parentSessionId }, signal));
      throw new HostedWriterError("Previous writers were confirmed. Review their chats before starting another build.");
    }
    const archived = await bounded(client.listArchivedSessions());
    const existing = [...sessions, ...archived];
    const prepared = existing.find(item => item.id.toLowerCase() === key);
    const others = existing.filter(item => item !== prepared);
    requireWriter(!others.some(item => item.taskId.toLowerCase() === key),
      "This writer ID is already in use. Check the existing session.");
    if (prepared) {
      verifyChild(parent, prepared, link);
      requireWriter(prior && prepared.writer?.label === writer.label && sameTarget(prepared.writer.target, writer.target),
        "This writer belongs to another assignment. Check the existing session.");
      verifyChild(parent, prepared, link, writer);
    } else {
      requireWriter(!prior?.identity, uncertain);
      const ids = new Set(existing.filter(row => row.writer?.parentSessionId === parent.id).map(row => row.id));
      requireWriter(ids.size < 8, "This chat has eight writers including archived chats. Start a new conversation for more builds.");
    }
    const project = await bounded(projectFor(client, parent, signal));
    checkOwner();
    requireWriter(project.repository.id === repositoryId && (!prior ||
      (prior.userId === parent.userId && prior.selectedBranch === project.selectedBranch)), uncertain);
    if (link.branch && link.branch !== project.selectedBranch) {
      const { branches } = await bounded(client.listRepositoryBranches({
        owner: project.repository.owner, repo: project.repository.name, perPage: 100,
      }));
      requireWriter(branches.some(item => item.name === link.branch), "Check the selected writer branch.");
    }
    const selection = writer.target.harness === "native" ? null : writer.target;
    const revision = target.harness === "native" ? undefined : target.accountRevision;
    if (selection) await bounded(checkTarget(client, placement, selection, revision));
    if (target.harness === "native") await bounded(checkProvider(client, parent, target));
    checkOwner();
    const attempt = prior ?? { request, userId: parent.userId, selectedBranch: project.selectedBranch,
      branch: link.branch ?? project.selectedBranch, commandId: crypto.randomUUID() };
    pending.set(key, attempt);
    const created = prepared ?? await bounded(client.createSession({
      sessionId, workspaceId, repository: parent.repository, mode: "build",
      title: "Build " + sessionId.slice(0, 6) + " · " + writer.label, writer,
    }));
    verifyChild(parent, created, link, writer);
    requireWriter(!others.some(item => item.taskId === created.taskId),
      "The writer needs an independent task. Refresh sessions.");

    checkOwner();
    const identity = attempt.identity ??= await bounded(client.reserveTurnScope({ sessionId, runId, clientMessageId }));
    const { threadId } = identity;
    requireWriter(identity.workspaceId === workspaceId && threadId !== parent.threadId &&
      (!created.threadId || created.threadId === threadId) && !identity.revisionOfTurnId && !identity.continuationOfTurnId,
    "Could not confirm a new writer thread. Refresh sessions.");
    requireWriter(!others.some(item => item.threadId === threadId),
      "The writer needs an independent thread. Refresh sessions.");
    const childProject = await bounded(projectFor(client, { ...created, threadId }, signal));
    const { repository, selectedBranch } = project;
    requireWriter(childProject.repository.id === repository.id && childProject.selectedBranch === selectedBranch,
      "The project or branch changed. Review the child session.");

    const owner = { ...placement, sessionId, threadId };
    const matches = (receipt: HarnessSelectionResponse) =>
      receipt.sessionId === sessionId && receipt.threadId === threadId &&
      receipt.environmentId === environmentId && receipt.workspaceId === workspaceId;
    const changed = "The writer selection changed. Review the child agent before sending.";
    checkOwner();
    const previous = await bounded(client.readHarnessSelection(owner));
    checkOwner();
    requireWriter(matches(previous), changed);
    const selected = selection && previous.revision === 0 && !previous.selection ? await bounded(client.selectHarness({
      ...owner, clientCommandId: attempt.commandId, expectedRevision: 0, selection,
    })) : previous;
    const expected = (receipt: HarnessSelectionResponse) => matches(receipt) &&
      (selection ? receipt.revision === 1 && sameTarget(receipt.selection, selection)
        : receipt.revision === 0 && receipt.selection === null);
    requireWriter(expected(selected), changed);
    checkOwner();
    const current = await bounded(client.listSessions({ includeActivity: true }));
    const liveParent = parentOf(current, link);
    requireWriter(liveParent.taskId === parent.taskId && liveParent.userId === parent.userId &&
      liveParent.repository === parent.repository && liveParent.threadId === parent.threadId,
    "The parent session changed. Refresh the project.");
    const child = current.find(item => item.id === sessionId);
    verifyChild(liveParent, child, link, writer);
    requireWriter(child.threadId === threadId && child.taskId === created.taskId &&
      !current.some(item => item.id !== sessionId && (item.taskId === child.taskId || item.threadId === threadId)), changed);
    const live = await bounded(client.readHarnessSelection(owner));
    requireWriter(expected(live), changed);
    checkOwner();
    requireWriter(await bounded(checkPrincipal(client, liveParent, environmentId)) === repositoryId, changed);
    if (target.harness === "native") await bounded(checkProvider(client, liveParent, target));
    else if (selection) await bounded(checkTarget(client, placement, selection, revision));
    const latest = await bounded(projectFor(client, child, signal));
    requireWriter(latest.repository.id === repository.id && latest.selectedBranch === selectedBranch,
      "The project or branch changed. Review the child session.");
    const binding = await bounded(bindingFor(liveParent, child, environmentId, repositoryId,
      selectedBranch, attempt.branch, target.harness === "native" ? target.admissionId : null));
    checkOwner();
    await bounded(rememberWriter({ parentSessionId, sessionId, threadId, turnId: identity.turnId,
      runAttemptId: identity.runAttemptId, binding }));
    if (signal?.aborted) {
      await bounded(forgetWriter(sessionId));
      checkOwner();
    }
    dispatched = true;
    const submission = client.submitHostedChat({
      sessionId, runId, clientMessageId, identity, mode: "build", productMode: "ask_always",
      harnessId: "cloudflare-sandbox",
      ...(target.harness === "native" ? { providerId: target.providerId, modelId,
        expectedCredentialId: target.admissionId } : { harnessMode: "delegated" as const }),
      harnessSelection: { environmentId, selectionRevision: selected.revision, selection },
      repositoryOwner: repository.owner, repositoryName: repository.name,
      repositoryBaseUrl: repository.repoUrl, repositoryBranch: attempt.branch,
      messages: [{ id: clientMessageId, role: "user", content: prompt }],
    }, envelope => {
      checkOwner();
      requireWriter(!expired, uncertain);
      requireWriter(!attempt.sent, uncertain);
      attempt.sent = true;
      return envelope;
    });
    const ack = await bounded(submission);
    requireWriter(ack.httpStatus >= 200 && ack.httpStatus < 300 &&
      ack.runtimeStatus >= 200 && ack.runtimeStatus < 300 && ack.runId === runId &&
      ack.threadId === threadId && ack.turnId === identity.turnId && ack.runAttemptId === identity.runAttemptId, uncertain);
    await bounded(forgetWriter(sessionId));
    pending.delete(key);
    return { session: child, scope: { ...identity, sessionId, runId } };
  } catch (error) {
    if (!dispatched) checkOwner();
    if (error instanceof HostedWriterError) throw error;
    if (dispatched && error instanceof AppServerClientError && error.method === "turn/submit" &&
        (error.serverCode === "conflict" || (error.cause instanceof AppServerTransportError && error.cause.statusCode === 409))) {
      throw new HostedWriterError("The server reported a conflict. Check the child chat and confirm the account before retrying.");
    }
    throw new HostedWriterError(dispatched ? uncertain : "Could not prepare the writer. Refresh sessions and check agent access.");
  } finally {
    clearTimeout(deadline);
    launching.delete(key);
  }
}

export async function stopHostedWriter(client: AppServerClient, input: Link & { runId: string }): Promise<void> {
  const parsed = linkSchema.extend({ runId: RunIdSchema }).strict().safeParse(input);
  const stale = "The active writer changed. Refresh sessions before stopping it.";
  requireWriter(parsed.success, stale);
  const link = parsed.data;
  const { childSessionId: sessionId, runId, workspaceId } = link;
  try {
    const sessions = await client.listSessions({ includeActivity: true });
    const parent = parentOf(sessions, link);
    const child = sessions.find(item => item.id === sessionId);
    verifyChild(parent, child, link);
    requireWriter(child.threadId && child.activeRunId === runId && parent.activeRunId !== runId, stale);
    const scope = await client.getTurnScope({ sessionId, runId });
    requireWriter(scope && scope.workspaceId === workspaceId && scope.threadId === child.threadId, stale);
    const { threadId, turnId, runAttemptId } = scope;
    const result = await client.interruptTurn({
      workspaceId, sessionId, runId, threadId, turnId, runAttemptId, reason: "User stopped the writer.",
    });
    const event = result.terminalEvent;
    requireWriter(result.runId === runId && (event
      ? event.threadId === threadId && event.turnId === turnId && event.runAttemptId === runAttemptId &&
        (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted")
      : result.accepted), stale);
  } catch (error) {
    if (error instanceof HostedWriterError) throw error;
    throw new HostedWriterError("Could not confirm the stop request. Refresh the writer session.");
  }
}
