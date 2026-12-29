import { createHostedAppServerClient } from "./appServerClient";
import type {
  HostedCommitPayload,
  CreateBranchPayload,
  CreatePullRequestFromRunPayload,
  PushPayload,
  StageFilesRequest,
} from "@repo/shared-types";

interface GitRequestContext {
  runId: string;
  sessionId?: string;
}

function client() {
  return createHostedAppServerClient({ timeoutMs: null, maxResponseBytes: null });
}

export async function getGitStatus(context: GitRequestContext) {
  return client().getGitStatus({ ...context, liveReview: true });
}

export async function getGitDiff(context: GitRequestContext & { path: string; staged?: boolean }) {
  return client().getGitDiff(context);
}

export async function stageGitFiles(context: GitRequestContext & StageFilesRequest) {
  return client().stageGitFiles(context);
}

export async function commitGitChanges(
  context: { runId: string; sessionId: string; payload: HostedCommitPayload },
  signal?: AbortSignal,
) {
  return createHostedAppServerClient({ signal, timeoutMs: 120_000, maxResponseBytes: 8_000_000 }).commitGitChanges(context);
}

export async function createGitBranch(context: GitRequestContext & { payload: CreateBranchPayload }) {
  return client().createGitBranch(context);
}

export async function pushGitBranch(context: GitRequestContext & { payload: PushPayload }) {
  return client().pushGitBranch(context);
}

export async function createGitPullRequest(context: GitRequestContext & { payload: CreatePullRequestFromRunPayload }) {
  return client().createGitPullRequest(context);
}
