import { AppServerOperationError } from "@legioncode/app-server/server";
import { type EncryptedToken, decryptToken, GitHubAPIClient, GitHubAPIError } from "@legioncode/github-bridge";
import { CloudFilesystemSnapshotSchema, type CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { filesystemOperation } from "../secure-execution/SecureExecutionSessionClient";
import type { Env } from "../../types/ai";
import { getUserSessionByUserId } from "../AuthService";

export const repositoryAccessMessage = "GitHub repository access is unavailable. Use Settings → Git & worktrees → Restore access to check your existing grant.";

export function githubAccessRequired() {
  return new AppServerOperationError(403, "forbidden", repositoryAccessMessage,
    "GITHUB_AUTHENTICATION_REQUIRED", false);
}

export async function readRepositoryToken(env: Env, encryptedToken?: EncryptedToken) {
  if (!encryptedToken) throw githubAccessRequired();
  try {
    return await decryptToken(encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
  } catch {
    throw new AppServerOperationError(503, "server_unavailable",
      "LegionCode could not read the saved GitHub connection.", "GITHUB_CONNECTION_UNAVAILABLE", true);
  }
}

// Only wrap read operations. An account may have reconnected GitHub while a
// worker was running. Never reuse its old client or replay a mutating operation.
export async function withCloudGitHubAccess<T>(env: Env, owner: string,
  operation: (client: GitHubAPIClient, token: string) => Promise<T>): Promise<T> {
  async function readGrant() {
    const session = await getUserSessionByUserId(env, owner);
    if (session?.userId !== owner) throw githubAccessRequired();
    return readRepositoryToken(env, session.encryptedToken);
  }
  const token = await readGrant();
  try {
    return await operation(new GitHubAPIClient(token), token);
  } catch (error) {
    if (!(error instanceof GitHubAPIError) || error.rateLimited || ![401, 403, 404].includes(error.status)) throw error;
    const current = await readGrant();
    if (current === token) throw error;
    return operation(new GitHubAPIClient(current), current);
  }
}

type Repositories = CloudEnvironmentDefinition["repositories"];
type Target = Repositories[number];

class RepositoryError extends GitHubAPIError {
  constructor(readonly target: Target, error: GitHubAPIError) {
    super(error.status, "GitHub repository validation failed", error.rateLimited);
  }
}

export async function inspectRepository(client: GitHubAPIClient, repo: Target, ref?: string) {
  try {
    const found = await client.getRepository(repo.owner, repo.name);
    if (String(found.id) !== repo.id || found.owner.login !== repo.owner || found.name !== repo.name)
      throw new AppServerOperationError(409, "conflict", `Repository identity changed for ${repo.owner}/${repo.name}. Select it again.`);
    if (ref === undefined) return { found };
    const sha = await client.getBranchSha(repo.owner, repo.name, ref || found.default_branch);
    const commit = await client.getCommit(repo.owner, repo.name, sha);
    if (commit.sha !== sha || !/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{40}$/.test(commit.tree.sha))
      throw new AppServerOperationError(409, "conflict", "GitHub commit changed during setup.");
    return { found, checkout: { id: repo.id, owner: repo.owner, name: repo.name, commit: sha, tree: commit.tree.sha } };
  } catch (error) {
    if (error instanceof GitHubAPIError) throw new RepositoryError(repo, error);
    throw error;
  }
}

export async function authorizeSnapshotRepositories(env: Env, owner: string, repos: Repositories, branch?: string) {
  try {
    return await withCloudGitHubAccess(env, owner, async (client, token) => {
      const results = await Promise.all(repos.map((repo, index) =>
        inspectRepository(client, repo, index === 0 || branch === undefined ? branch : "")));
      return { client, token, verified: results.map(result => result.found),
        repositories: results.flatMap(result => result.checkout ? [result.checkout] : []) };
    });
  } catch (error) {
    if (error instanceof RepositoryError) {
      const name = `${error.target.owner}/${error.target.name}`;
      if (error.rateLimited || error.status === 429)
        throw new AppServerOperationError(429, "server_unavailable", `GitHub rate limit reached for ${name}. Retry later.`, "GITHUB_RATE_LIMITED", true);
      if (error.status === 401) throw githubAccessRequired();
      if ([403, 404].includes(error.status))
        throw new AppServerOperationError(403, "forbidden",
          `Cannot read ${name}. Check the branch and repository access in Settings → Git & worktrees → Choose repository.`,
          "GITHUB_ACCESS_DENIED", false);
      throw new AppServerOperationError(503, "server_unavailable", `Could not verify ${name} with GitHub. Retry later.`, "GITHUB_UNAVAILABLE", true);
    }
    throw error;
  }
}

export async function buildEnvironment(env: Env, owner: string, draft: CloudEnvironmentDefinition, branch: string, expectedRevisions?: readonly string[]) {
  const { token, repositories } = await authorizeSnapshotRepositories(env, owner, draft.repositories, branch);
  if (expectedRevisions && (repositories.length !== expectedRevisions.length ||
      repositories.some((repo, index) => repo.commit !== expectedRevisions[index]))) {
    throw new AppServerOperationError(409, "conflict", "A repository changed during setup. Retry setup to inspect the latest revision.");
  }
  const result = await filesystemOperation(env, {
    action: "build", owner, gitToken: token, installScript: draft.installScript, repositories, variables: draft.access?.variables,
  });
  const snapshot = CloudFilesystemSnapshotSchema.parse(result.snapshot);
  if (JSON.stringify(snapshot.repositories) !== JSON.stringify(repositories)) throw new Error("Snapshot identity mismatch");
  return snapshot;
}
