import { AppServerOperationError } from "@legioncode/app-server/server";
import { GitHubAPIError } from "@legioncode/github-bridge";
import {
  WorkspaceSnapshotSchema,
  createWorkspaceSnapshotId,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type WorkspaceSnapshot,
} from "@repo/platform-protocol";
import { DomainError } from "../../domain/errors";
import { withCloudGitHubAccess } from "../../services/workspaces/CloudFilesystem";
import type { Env } from "../../types/ai";

export interface AuthorizedRepositorySelection {
  readonly owner: string;
  readonly repo: string;
  readonly branch?: string;
  readonly baseUrl?: string;
}

export interface WorkspaceSnapshotCaptureInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly repository: AuthorizedRepositorySelection;
  readonly correlationId: string;
  readonly pin?: { repositoryId?: string; commit?: string; tree?: string; branch?: string };
}

export interface WorkspaceSnapshotCapturePort {
  capture(input: WorkspaceSnapshotCaptureInput): Promise<WorkspaceSnapshot>;
}

/**
 * Resolves an authenticated repository selection to an immutable Git commit
 * and tree. The caller-provided branch is advisory only; GitHub and the user's
 * OAuth session are the authority for repository access and resolution.
 */
export class AuthorizedWorkspaceSnapshotCaptureService implements WorkspaceSnapshotCapturePort {
  constructor(private readonly env: Env) {}

  async capture(
    input: WorkspaceSnapshotCaptureInput,
  ): Promise<WorkspaceSnapshot> {
    assertGitHubRepositorySelection(input.repository, input.correlationId);
    const { owner, repo } = input.repository;
    const pin = input.pin;
    try {
      const { repository, requestedRef, commit } = await withCloudGitHubAccess(this.env, input.userId, async client => {
        const repository = await client.getRepository(owner, repo);
        if ((pin?.repositoryId && String(repository.id) !== pin.repositoryId) ||
            repository.full_name.toLowerCase() !== `${owner}/${repo}`.toLowerCase())
          throw new DomainError("CLOUD_REPOSITORY_ACCESS_DENIED", "The repository identity changed. Select it again.",
            409, false, input.correlationId);
        const requestedRef = pin?.branch || input.repository.branch?.trim() || repository.default_branch;
        // The head may have advanced since admission. Resolve that exact commit
        // through the current user's grant and reject a mismatched tree.
        const commitId = pin?.commit || await client.getBranchSha(owner, repo, requestedRef);
        const commit = await client.getCommit(owner, repo, commitId);
        if (commit.sha !== commitId || (pin?.tree && pin.tree !== commit.tree.sha))
          throw new DomainError("CLOUD_ENVIRONMENT_UNAVAILABLE", "The pinned revision could not be verified. Rebuild the environment.",
            409, false, input.correlationId);
        return { repository, requestedRef, commit };
      });
      const workspaceId = workspaceIdFromExternalId(input.workspaceId);
      const authorizedByUserId = userIdFromExternalId(input.userId);
      const resolvedRef = `refs/heads/${requestedRef}`;
      const repositoryIdentity = {
        provider: "github" as const,
        owner: repository.owner.login,
        name: repository.name,
        canonicalUrl: repository.html_url,
      };
      const capturedAt = new Date().toISOString();

      return WorkspaceSnapshotSchema.parse({
        kind: "workspace_snapshot",
        snapshotId: createWorkspaceSnapshotId(),
        workspaceId,
        repository: repositoryIdentity,
        authorizedCommitId: commit.sha,
        authorizedTreeId: commit.tree.sha,
        manifestDigest: await sha256Canonical({
          version: 1,
          workspaceId,
          repository: repositoryIdentity,
          commitId: commit.sha,
          treeId: commit.tree.sha,
        }),
        configDigest: await sha256Canonical({
          version: 1,
          source: "repository_selection",
          requestedRef,
          resolvedRef,
        }),
        capturedAt,
        provenance: {
          kind: "authorized_repository",
          requestedRef,
          resolvedRef,
          authorizedByUserId,
          authorizationContextDigest: await digestGitHubSnapshotAuthorization(authorizedByUserId, repository),
        },
      });
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if ((error instanceof AppServerOperationError && error.operationCode === "GITHUB_AUTHENTICATION_REQUIRED") ||
          (error instanceof GitHubAPIError && error.status === 401))
        throw new DomainError("TASK_SNAPSHOT_AUTH_REQUIRED", "Reconnect GitHub in Settings → Git → Manage GitHub access.",
          401, false, input.correlationId);
      if (error instanceof GitHubAPIError && !error.rateLimited && [403, 404].includes(error.status))
        throw new DomainError("CLOUD_REPOSITORY_ACCESS_DENIED",
          `Cannot read ${owner}/${repo}. Check the selected revision and grant access in Settings → Git → Manage GitHub access.`,
          403, false, input.correlationId);
      throw new DomainError(
        "TASK_SNAPSHOT_RESOLUTION_FAILED",
        "The selected repository and branch could not be resolved to an authorized immutable commit.",
        409,
        true,
        input.correlationId,
      );
    }
  }
}

function assertGitHubRepositorySelection(
  repository: AuthorizedRepositorySelection,
  correlationId: string,
): void {
  const baseUrl = repository.baseUrl?.trim();
  if (
    ![repository.owner, repository.repo].every(value => /^[a-zA-Z0-9_.-]{1,100}$/.test(value) && value !== "." && value !== "..") ||
    (baseUrl && !/^https:\/\/(?:www\.)?github\.com(?:\/|$)/iu.test(baseUrl))
  ) {
    throw new DomainError(
      "TASK_SNAPSHOT_REPOSITORY_UNSUPPORTED",
      "Select an authorized GitHub repository before starting this cloud task.",
      428,
      false,
      correlationId,
    );
  }
}

export function digestGitHubSnapshotAuthorization(
  subject: string,
  repository: { id: number; full_name: string; private: boolean },
): Promise<string> {
  return sha256Canonical({
    version: 1, subject, repositoryId: repository.id, repository: repository.full_name, private: repository.private,
  });
}

async function sha256Canonical(value: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(
    JSON.stringify(sortCanonical(value)),
  );
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function sortCanonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCanonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sortCanonical(child)]),
  );
}
