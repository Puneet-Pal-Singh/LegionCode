import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { LocalPersistence } from "@repo/event-store/local";
import {
  HarnessSelectionSchema, requestedReviews, type HarnessSelection, type LocalWorkspaceGrant,
  type TurnAdmission, type TurnDiffPayload, type TurnId,
} from "@repo/platform-protocol";
import type { LocalHarnessOperations } from "./harness/LocalHarnessOperations.js";
import type { LocalThreadService } from "./local-threads.js";
import { readLocalTurnArtifactPublication } from "./local-turn-artifact-publication.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import type { LocalWorktreeSourceObservation } from "./local-worktree-source-observation.js";
import type { LocalTurnStartParams } from "./protocol.js";

const sensitive = /(?:password|passwd|secret|token|api[ _-]?key|authorization|cookie|credentials?|private[ _-]?key|access[ _-]?key|session[ _-]?id|bearer\s+|\.env\b|\.ssh\b|-----BEGIN|(?:sk-|gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|AKIA|AIza|eyJ)[\w-]{8,}|:\/\/[^/\s]+@|[\w+/=-]{48,})/i;

export function delegatedWriterTask(prompt: string): string | undefined {
  const match = /^delegate to codex in an isolated worktree:([\s\S]*)$/i.exec(prompt.trim());
  if (!match) return;
  const task = match[1]!.trim();
  if (!task || task.length > 24_000 || sensitive.test(task.normalize("NFKC")) || /[\p{Cf}]/u.test(task) ||
      /\bdelegate\b|^\/worktree\b/i.test(task) || requestedReviews(task).length)
    throw new Error("Supply one isolated Codex task without sensitive text or further delegation.");
  return task;
}

interface WriterRequest {
  parent: TurnAdmission;
  selection: HarnessSelection;
  task: string;
  signal: AbortSignal;
  directory: string;
  persistence: LocalPersistence;
  workspaces: LocalWorkspaceService;
  threads: LocalThreadService;
  operations: LocalHarnessOperations;
  worktreeSource: Pick<LocalWorktreeSourceObservation, "request">;
  assertCurrent(): Promise<void>;
  start(params: LocalTurnStartParams, expected: {
    connectionId: string; authOwnerGeneration: number; workspaceGrantId: string; signal: AbortSignal;
  }): Promise<TurnAdmission>;
  waitForSettlement(child: TurnAdmission): Promise<void>;
  interrupt(child: TurnAdmission): Promise<void>;
  readDiff(turnId: TurnId): Promise<TurnDiffPayload | null>;
}

const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

async function verifiedSelection(input: WriterRequest, admission: TurnAdmission) {
  const { persistence, selection, signal } = input;
  signal.throwIfAborted();
  const { run, turn, runAttemptId, userMessage, clientRequestId } = admission;
  const saved = await persistence.turnAdmissions.findByRequest(run.threadId, clientRequestId);
  const thread = await input.threads.get(run.threadId);
  const captured = run.harnessSelection;
  const binding = await persistence.harnessBindings.read({ userId: run.userId, turnId: turn.id, runAttemptId });
  if (!binding || binding.selection.sessionId !== run.threadId || binding.selection.threadId !== run.threadId ||
      binding.selection.workspaceId !== run.workspaceId || binding.selection.userId !== run.userId ||
      binding.selection.runId !== run.id || binding.selection.turnId !== turn.id ||
      binding.selection.runAttemptId !== runAttemptId || !captured?.selection || saved?.turn.id !== turn.id || saved.run.id !== run.id ||
      saved.runAttemptId !== runAttemptId || !isDeepStrictEqual(saved.userMessage, userMessage) ||
      !isDeepStrictEqual(saved.run.harnessSelection, captured) || thread.status !== "active" || thread.parentThreadId ||
      thread.archivedAt || thread.workspaceId !== run.workspaceId || thread.userId !== run.userId ||
      userMessage.type !== "user_message" || userMessage.content.attachments || userMessage.content.images ||
      userMessage.content.reviewTargets || userMessage.content.reviewSource)
    throw new Error("The saved worktree request is unavailable.");
  const frozen = HarnessSelectionSchema.parse(JSON.parse(binding.selection.selectionJson) as unknown);
  const grant = await input.workspaces.requireExecutionGrant(run.workspaceId);
  if (frozen.harness !== "codex" || frozen.billingSource !== "api_key" || frozen.policyId !== "perm_localagentedit" ||
      frozen.policyId !== run.permissionProfileId || frozen.runId !== run.id || frozen.turnId !== turn.id ||
      frozen.runAttemptId !== runAttemptId || frozen.threadId !== run.threadId || frozen.userId !== run.userId ||
      frozen.workspaceId !== run.workspaceId || frozen.environmentId !== persistence.environmentId ||
      frozen.workspaceGrantId !== digest([run.workspaceId, grant.grant.grantedAt, grant.gitMetadataIdentity]) ||
      frozen.selectionRevision !== captured.selectionRevision || frozen.environmentId !== captured.environmentId ||
      !isDeepStrictEqual(captured.selection, { harness: frozen.harness, connectionId: frozen.connectionId,
        modelId: frozen.modelId, instanceId: frozen.instanceId }) || frozen.modelId !== run.modelId ||
      frozen.connectionId !== selection.connectionId || frozen.authOwnerGeneration !== selection.authOwnerGeneration ||
      frozen.modelId !== selection.modelId || frozen.userId !== selection.userId || frozen.policyRevision !== selection.policyRevision)
    throw new Error("The worktree execution binding changed.");
  await input.assertCurrent();
  signal.throwIfAborted();
  return { frozen, grant, prompt: userMessage.content.text };
}

async function verifyParent(input: WriterRequest) {
  const { frozen, grant, prompt } = await verifiedSelection(input, input.parent);
  if (!isDeepStrictEqual(frozen, input.selection) || typeof prompt !== "string" || delegatedWriterTask(prompt) !== input.task)
    throw new Error("The isolated task does not match the saved parent request.");
  return grant;
}

async function privateDirectory(path: string) {
  const entry = await lstat(path, { bigint: true });
  if (!entry.isDirectory() || entry.uid !== BigInt(process.geteuid!()) || (entry.mode & 0o077n) || await realpath(path) !== path)
    throw new Error("The managed worktree directory is unavailable.");
  return entry;
}

async function provision(input: WriterRequest, operationId: string) {
  const source = await verifyParent(input);
  const { directory, signal } = input;
  if (directory === source.path || directory.startsWith(source.path + "/"))
    throw new Error("Managed worktrees must be outside the source.");
  await privateDirectory(directory);
  const parent = join(directory, "writer-" + operationId);
  // Exclusive and durable. Never retry an uncertain Git operation in a new directory.
  signal.throwIfAborted();
  await mkdir(parent, { mode: 0o700 }).catch(() => {
    throw new Error("A private directory could not be reserved. Check for an existing task before retrying.");
  });
  const info = await privateDirectory(parent);
  const { workspaceId, grantedAt } = source.grant;
  const result = await input.worktreeSource.request({ type: "worktree-source", mode: "create", purpose: "delegate",
    workspaceId, grantedAt, parent, operationId, device: String(info.dev), inode: String(info.ino) }, signal, () => {});
  if (result.status !== "created") throw new Error("Unable to verify a clean committed source and isolated worktree.");
  const target = join(parent, "legioncode-delegate-" + operationId);
  const assertCurrent = async () => {
    await verifyParent(input);
    const current = await privateDirectory(parent);
    if (current.dev !== info.dev || current.ino !== info.ino || await realpath(target) !== target)
      throw new Error("The managed worktree changed.");
    signal.throwIfAborted();
  };
  await assertCurrent();
  return input.workspaces.grantDelegatedWorktree(target, operationId, source.grant, assertCurrent);
}

// The child has no interactive approval surface. Stop on a request, never grant it implicitly.
async function settle(input: WriterRequest, child: TurnAdmission) {
  let stopping: Promise<void> | undefined;
  let interrupted = false;
  const stop = () => {
    stopping ??= input.interrupt(child).catch(() => { interrupted = true; });
  };
  input.signal.addEventListener("abort", stop, { once: true });
  if (input.signal.aborted) stop();
  const done = new AbortController();
  const settled = input.waitForSettlement(child).then(() => done.abort(), error => {
    done.abort();
    return { error };
  });
  try {
    let afterSequence: number | null = null;
    while (!stopping && !done.signal.aborted) {
      const page = await input.persistence.lifecycleEvents.replay({
        turnId: child.turn.id, afterSequence, limit: 128, maxBytes: 2 * 1024 * 1024,
      });
      for (const event of page.events) {
        if (event.runAttemptId !== child.runAttemptId || event.threadId !== child.run.threadId ||
            event.type === "approval.requested" || event.type === "user_input.requested")
          throw new Error("Delegated Codex work requires interaction. The isolated task was stopped.");
        afterSequence = event.sequence;
      }
      if (page.nextSequence === null)
        await delay(500, undefined, { signal: done.signal }).catch(error => {
          if (!done.signal.aborted) throw error;
        });
    }
  } catch (error) {
    stop();
    throw error;
  } finally {
    try {
      await stopping;
      const failure = await settled;
      if (failure) throw failure.error;
    } finally {
      input.signal.removeEventListener("abort", stop);
    }
  }
  if (interrupted) throw new Error("Delegated interruption was not confirmed.");
  input.signal.throwIfAborted();
}

async function result(input: WriterRequest, child: TurnAdmission, grant: LocalWorkspaceGrant, clientRequestId: string) {
  await settle(input, child);
  const { frozen, prompt } = await verifiedSelection(input, child);
  const { run, turn, runAttemptId } = child;
  if (prompt !== input.task || clientRequestId !== child.clientRequestId || run.workspaceId !== grant.workspaceId ||
      grant.grantedAt !== (await input.workspaces.requireExecutionGrant(run.workspaceId)).grant.grantedAt)
    throw new Error("The isolated task changed.");
  const { persistence } = input;
  const publication = await readLocalTurnArtifactPublication(persistence.lifecycleEvents, child);
  const receipt = await persistence.readAttachmentRetirement({ userId: run.userId, turnId: turn.id, runAttemptId });
  if (publication.terminal?.type !== "turn.completed" || receipt.status !== "verified_retirement" ||
      receipt.retirements.length !== 1 || receipt.retirements[0]?.terminalEventId !== publication.terminal.eventId ||
      receipt.retirements[0].origin.instanceId !== frozen.instanceId ||
      receipt.retirements[0].origin.authOwnerGeneration !== frozen.authOwnerGeneration)
    throw new Error("The delegated Codex task has no verified completion.");
  const diff = await input.readDiff(turn.id);
  if (!diff || diff.turnId !== turn.id || !isDeepStrictEqual(diff, publication.diff))
    throw new Error("The delegated Codex task has no verified saved changes.");
  await verifyParent(input);
  return diff;
}

export async function launchDelegatedWriter(input: WriterRequest) {
  const { parent, selection, operations, signal } = input;
  const { environmentId, connectionId, modelId, authOwnerGeneration } = selection;
  const taskId = digest(["delegated-writer-v1", environmentId, parent.run.userId, parent.run.workspaceId,
    parent.run.threadId, parent.clientRequestId, parent.runAttemptId]).slice(0, 32);
  const grant = await provision(input, taskId);
  const { workspaceId, grantedAt } = grant;
  const scope = { environmentId, workspaceId };
  await verifyParent(input);
  const thread = await input.threads.create({ expectedWorkspace: { workspaceId, grantedAt }, title: "Delegated Codex task" });
  const setup = await operations.setup({ ...scope, harness: "codex", connectionId, clientCommandId: "setup-" + taskId });
  const target = { harness: "codex" as const, connectionId, modelId, instanceId: setup.instance.instanceId };
  const selected = await operations.select({ ...scope, threadId: thread.id, sessionId: thread.id,
    clientCommandId: "select-" + taskId, expectedRevision: 0, selection: target });
  const current = await input.workspaces.requireExecutionGrant(workspaceId);
  if (!isDeepStrictEqual(selected.selection, target) || current.grant.grantedAt !== grantedAt)
    throw new Error("The delegated Codex destination changed.");
  await verifyParent(input);
  const clientRequestId = "writer-" + taskId;
  const child = await input.start({ workspaceId, threadId: thread.id, clientRequestId, prompt: input.task,
    harnessSelection: { environmentId, selectionRevision: selected.revision, selection: target } },
  { connectionId, authOwnerGeneration, workspaceGrantId: digest([workspaceId, grantedAt, current.gitMetadataIdentity]), signal });
  return { taskId, child, completed: result(input, child, grant, clientRequestId) };
}
