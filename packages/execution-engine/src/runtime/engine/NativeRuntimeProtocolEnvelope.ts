import {
  PermissionProfileIdSchema,
  RunAttemptIdSchema,
  RunSchema,
  ThreadIdSchema,
  TurnSchema,
  TurnIdSchema,
  WorkerIdSchema,
  workspaceIdFromExternalId,
  type Run as ProtocolRun,
  type RunAttemptId,
  type Turn,
} from "@repo/platform-protocol";
import type { RuntimeKernelDependencies } from "@repo/runtime-kernel";
import type { RunInput } from "../types.js";

export type KernelWorkspaceManifest = NonNullable<
  Awaited<
    ReturnType<
      NonNullable<RuntimeKernelDependencies["workspaceManifests"]>["getLatestByRunId"]
    >
  >
>;

export function buildProtocolEnvelope(input: {
  runId: string;
  sessionId: string;
  userId?: string;
  input: RunInput;
  turnId: Turn["id"];
  timestamp: string;
  canonicalRunAttemptId?: string;
  canonicalThreadId?: string;
  canonicalWorkspaceId?: string;
  revisionOfTurnId?: string;
  continuationOfTurnId?: string;
  originalPromptId?: string;
  workspace: {
    filesystemRoot: string;
    workingBranch: string;
    startTreeId: string;
    artifactNamespace: string;
  } | null;
}): {
  run: ProtocolRun;
  turn: Turn;
  runAttemptId: RunAttemptId;
  manifest: KernelWorkspaceManifest | null;
} {
  const workspaceId = workspaceIdFromExternalId(
    input.canonicalWorkspaceId ?? input.runId,
  );
  const threadId = input.canonicalThreadId
    ? ThreadIdSchema.parse(input.canonicalThreadId)
    : toProtocolId("thr", input.sessionId);
  const runAttemptId = input.canonicalRunAttemptId
    ? RunAttemptIdSchema.parse(input.canonicalRunAttemptId)
    : RunAttemptIdSchema.parse(toProtocolId("attempt", input.runId));
  const workerId = WorkerIdSchema.parse(toProtocolId("worker", input.runId));
  const permissionProfileId = PermissionProfileIdSchema.parse(
    toProtocolId("perm", input.runId),
  );
  const run = RunSchema.parse({
    id: input.runId,
    threadId,
    userId: toProtocolId("usr", input.userId ?? input.sessionId),
    workspaceId,
    status: "running",
    mode: input.input.mode === "plan" ? "plan" : "auto_edit",
    providerId: normalizeSlug(input.input.providerId, "default-provider", 64),
    // Provider model identifiers are protocol-validated, never rewritten.
    modelId: input.input.runtimeModelId ?? input.input.modelId ?? "default-model",
    workerId,
    permissionProfileId,
    executionCapability: input.workspace ? "repository" : "conversation",
    startedAt: input.timestamp,
    completedAt: null,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
    lastEventSequence: 0,
  });
  const manifest = input.workspace ? {
    runId: run.id,
    workspaceId: run.workspaceId,
    repoOwner: normalizeRepoPart(input.input.repositoryContext?.owner, "local"),
    repoName: normalizeRepoPart(
      input.input.repositoryContext?.repo,
      "workspace",
    ),
    repoUrl: buildRepoUrl(input.input.repositoryContext),
    baseBranch: input.input.repositoryContext?.branch ?? "dev",
    workingBranch: input.workspace.workingBranch,
    baseSha: input.workspace.startTreeId,
    headSha: input.workspace.startTreeId,
    executionLocation: "cloud_sandbox",
    workerId,
    filesystemRoot: input.workspace.filesystemRoot,
    artifactNamespace: input.workspace.artifactNamespace,
    permissionProfileId,
    state: "ready",
    lastError: null,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
  } satisfies KernelWorkspaceManifest : null;
  return {
    run,
    turn: TurnSchema.parse({
      id: input.turnId,
      threadId,
      runId: input.runId,
      parentTurnId: input.revisionOfTurnId
        ? TurnIdSchema.parse(input.revisionOfTurnId)
        : null,
      status: "queued",
      startedAt: null,
      completedAt: null,
      createdAt: input.timestamp,
      updatedAt: input.timestamp,
      lastEventSequence: 0,
    }),
    runAttemptId,
    ...(input.continuationOfTurnId
      ? {
          continuationOfTurnId: TurnIdSchema.parse(input.continuationOfTurnId),
          originalPromptId: input.originalPromptId,
        }
      : {}),
    manifest,
  };
}


function normalizeRepoPart(
  value: string | undefined,
  fallback: string,
): string {
  const normalized = (value ?? fallback).replace(/[^A-Za-z0-9._-]+/g, "-");
  return normalized || fallback;
}

function buildRepoUrl(context: RunInput["repositoryContext"]): string {
  if (
    context?.baseUrl?.startsWith("http://") ||
    context?.baseUrl?.startsWith("https://")
  ) {
    return context.baseUrl;
  }
  const owner = normalizeRepoPart(context?.owner, "local");
  const repo = normalizeRepoPart(context?.repo, "workspace");
  return `https://github.com/${owner}/${repo}`;
}

function normalizeSlug(
  value: string | undefined,
  fallback: string,
  maxLength: number,
): string {
  const normalized = (value ?? fallback)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength);
  return normalized || fallback;
}

export function toProtocolId(prefix: string, value: string): string {
  if (new RegExp(`^${prefix}_[a-zA-Z0-9][a-zA-Z0-9_-]{5,127}$`).test(value)) {
    return value;
  }
  const sanitized = value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 96);
  const suffix = sanitized.length >= 6 ? sanitized : `${sanitized}000000`;
  return `${prefix}_${suffix}`;
}
