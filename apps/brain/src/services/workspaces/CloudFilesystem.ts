import { AppServerOperationError } from "@legioncode/app-server/server";
import { decryptToken, GitHubAPIClient } from "@legioncode/github-bridge";
import { CloudFilesystemSnapshotSchema, type CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { CLOUD_FILESYSTEM_PATH, type CloudFilesystemRequest } from "@repo/worker-protocol/private/cloud-filesystem";
import type { Env } from "../../types/ai";
import { getUserSessionByUserId } from "../AuthService";

export async function filesystemOperation(env: Env, body: CloudFilesystemRequest, session?: { id: string; token: string }) {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret) throw new Error("Missing execution service");
  const query = session ? "?session=" + encodeURIComponent(session.id) : "";
  const response = await env.SECURE_API.fetch("http://internal" + CLOUD_FILESYSTEM_PATH + query, {
    method: "POST", redirect: "manual", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret,
      ...(session ? { Authorization: "Bearer " + session.token } : {}) },
  });
  const data = await response.json().catch(() => null) as { snapshot?: unknown; restored?: unknown; stage?: unknown } | null;
  if (!response.ok || !data) {
    const stage = typeof data?.stage === "string" && ["authorization", "checkout", "installation", "archive", "verification", "restore"].includes(data.stage)
      ? data.stage : "sandbox preparation";
    throw new AppServerOperationError(409, "conflict", "Cloud " + stage + " failed. Check repository access and setup commands. The previous publication is unchanged.");
  }
  return data;
}

export async function authorizeSnapshotRepositories(env: Env, owner: string, repos: CloudEnvironmentDefinition["repositories"]) {
  const session = await getUserSessionByUserId(env, owner);
  if (!session?.encryptedToken) throw new AppServerOperationError(401, "unauthorized", "Reconnect GitHub.");
  const token = await decryptToken(session.encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
  const client = new GitHubAPIClient(token);
  const verified = await Promise.all(repos.map(async repo => {
    const found = await client.getRepository(repo.owner, repo.name);
    if (String(found.id) !== repo.id || found.owner.login !== repo.owner || found.name !== repo.name)
      throw new AppServerOperationError(409, "conflict", "Repository identity changed. Select it again.");
    return found;
  }));
  return { client, token, verified };
}

export async function buildEnvironment(env: Env, owner: string, draft: CloudEnvironmentDefinition, branch: string) {
  const { client, token, verified } = await authorizeSnapshotRepositories(env, owner, draft.repositories);
  const repositories = await Promise.all(draft.repositories.map(async (repo, index) => {
    const ref = index === 0 ? branch : verified[index]!.default_branch;
    const sha = await client.getBranchSha(repo.owner, repo.name, ref);
    const commit = await client.getCommit(repo.owner, repo.name, sha);
    if (commit.sha !== sha) throw new AppServerOperationError(409, "conflict", "GitHub commit changed during setup.");
    return { ...repo, commit: sha, tree: commit.tree.sha };
  }));
  const result = await filesystemOperation(env, {
    action: "build", owner, gitToken: token, installScript: draft.installScript, repositories,
  });
  const snapshot = CloudFilesystemSnapshotSchema.parse(result.snapshot);
  if (JSON.stringify(snapshot.repositories) !== JSON.stringify(repositories)) throw new Error("Snapshot identity mismatch");
  return snapshot;
}
