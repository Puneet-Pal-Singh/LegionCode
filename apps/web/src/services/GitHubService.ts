/**
 * GitHub Service for Web Frontend
 *
 * Handles authentication state, repository listing, and GitHub API calls
 */

import { getBrainHttpBase } from "../lib/platform-endpoints.js";
import {
  GitHubSessionResponseSchema,
  type GitHubSessionResponse, type SignInProvider,
} from "@repo/shared-types";
import { deleteHostedAccount } from "@legioncode/sdk";
export type { AccountDeletionResult } from "@legioncode/sdk";
import type {
  RepositoryContentsResponse,
  RepositoryReadBranch,
  RepositoryReadRepository,
} from "@legioncode/sdk";
import {
  getRepositoryTree as getCachedRepositoryTree,
  listRepositoryBranches as listCachedRepositoryBranches,
} from "@legioncode/sdk/platform/repository-read-cache";
import { createHostedAppServerClient, getHostedAccountId } from "./api/appServerClient";

export type { GitHubUser, GitHubSessionResponse } from "@repo/shared-types";

export type Repository = RepositoryReadRepository;
export type Branch = RepositoryReadBranch;

const BRAIN_API_URL = getBrainHttpBase();

function getFetchOptions(options: RequestInit = {}): RequestInit {
  const headers = new Headers(options.headers || {});

  return {
    ...options,
    headers,
    credentials: "include",
  };
}

/**
 * Get current session from Brain API
 */
export async function getSession(): Promise<GitHubSessionResponse> {
  const response = await fetch(
    `${BRAIN_API_URL}/auth/session`,
    getFetchOptions({ cache: "no-store", signal: AbortSignal.timeout(15000) }),
  );

  if (!response.ok) {
    throw new Error(`Session check unavailable: HTTP ${response.status}`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("Session response was not valid JSON");
  }

  const result = GitHubSessionResponseSchema.safeParse(body);
  if (!result.success) {
    throw new Error("Session response had an invalid contract");
  }

  return result.data;
}

/**
 * Initiate GitHub OAuth flow
 */
export function beginSignIn(provider: SignInProvider, intent: "login" | "link" = "login"): void {
  window.location.assign(`${BRAIN_API_URL}/auth/${provider}/${intent}`);
}

export function deleteAccount(owner: string, confirmation: "DELETE") {
  return deleteHostedAccount(BRAIN_API_URL, fetch, owner, confirmation);
}

export async function removeConnection(owner: string, method: SignInProvider | "repositories") {
  const response = await fetch(BRAIN_API_URL + "/auth/remove", getFetchOptions({
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ owner, method }),
  }));
  if (!response.ok) throw new Error("Could not remove connection. Refresh your account and try again.");
}

// A top-level form POST binds this action to the signed-in app and lets
// the browser follow the OAuth redirect without exposing credentials to JS.
function requestRepositoryAccess(selectAccount: boolean, mode: "restore" | "reauthorize") {
  const form = document.createElement("form");
  form.method = "post";
  form.action = BRAIN_API_URL + "/auth/github/" + mode;
  for (const [name, value] of Object.entries({ owner: getHostedAccountId(), selectAccount: String(selectAccount) })) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}

export function restoreGitHubAccess() {
  requestRepositoryAccess(false, "restore");
}

export function initiateGitHubReauthorization() {
  requestRepositoryAccess(false, "reauthorize");
}

export function chooseGitHubAccount() {
  requestRepositoryAccess(true, "restore");
}

/**
 * Logout user
 */
export async function logout(): Promise<void> {
  const response = await fetch(
    `${BRAIN_API_URL}/auth/logout`,
    getFetchOptions({
      method: "POST",
    }),
  );
  if (!response.ok) {
    throw new Error(`Logout failed with status ${response.status}`);
  }
}

/**
 * List user's repositories
 */
export async function listRepositories(
  type: "all" | "owner" | "member" = "all",
  sort: "created" | "updated" | "pushed" | "full_name" = "updated",
  perPage?: number,
  page?: number,
): Promise<Repository[]> {
  const response = await createHostedAppServerClient({
    timeoutMs: null,
    maxResponseBytes: null,
  }).listRepositories({ type, sort, perPage, page });
  return response.repositories;
}

/**
 * List branches for a repository
 */
export async function listBranches(
  owner: string,
  repo: string,
  cacheAccountId: string | null = null,
): Promise<Branch[]> {
  const response = await listCachedRepositoryBranches(
    createHostedAppServerClient({ timeoutMs: null, maxResponseBytes: null }),
    cacheAccountId,
    { owner, repo },
  );
  return response.branches;
}

/**
 * Get repository tree structure
 */
export async function getRepositoryTree(
  owner: string,
  repo: string,
  sha: string = "HEAD",
  cacheAccountId: string | null = null,
): Promise<Array<{ path: string; type: string; sha: string }>> {
  const response = await getCachedRepositoryTree(
    createHostedAppServerClient({ timeoutMs: null, maxResponseBytes: null }),
    cacheAccountId,
    { owner, repo, sha },
  );
  return response.tree;
}

/**
 * Get file content from a repository
 */
export async function getFileContent(
  owner: string,
  repo: string,
  path: string,
  ref: string = "HEAD",
  signal?: AbortSignal,
): Promise<RepositoryContentsResponse> {
  const response = await createHostedAppServerClient({
    timeoutMs: null,
    maxResponseBytes: null,
    signal,
  }).getRepositoryContents({ owner, repo, path, ref });
  return response.contents;
}

/**
 * Handle OAuth callback cleanup.
 */
export function handleOAuthCallback(): {
  user: string | null;
  success: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const user = params.get("user");
  const hadLegacySessionParams = params.has("session") || params.has("user");

  if (hadLegacySessionParams) {
    window.history.replaceState({}, document.title, window.location.pathname);
    return { user, success: true };
  }

  return { user: null, success: false };
}
