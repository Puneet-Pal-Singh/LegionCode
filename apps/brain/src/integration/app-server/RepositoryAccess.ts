import { AppServerOperationError } from "@legioncode/app-server/server";
import { GitHubAPIClient, GitHubAPIError } from "@legioncode/github-bridge";
import { getAuthenticatedUserSession } from "../../services/AuthService";
import { githubAccessRequired, readRepositoryToken } from "../../services/workspaces/CloudFilesystem";
import type { Env } from "../../types/ai";

// App login, repository consent, and access to a particular ref are independent.
export async function requireRepositoryClient(request: Request, env: Env, userId: string) {
  const auth = await getAuthenticatedUserSession(request, env);
  if (!auth || auth.userId !== userId)
    throw new AppServerOperationError(401, "unauthorized", "Sign in to LegionCode again.");
  return new GitHubAPIClient(await readRepositoryToken(env, auth.session.encryptedToken));
}

export function repositoryApiError(
  error: GitHubAPIError,
): AppServerOperationError {
  if (error.rateLimited || error.status === 429) {
    return new AppServerOperationError(
      429,
      "server_unavailable",
      "GitHub rate limit reached. Retry later.",
      "GITHUB_RATE_LIMITED",
      true,
    );
  }
  if (error.status === 401) return githubAccessRequired();
  if (error.status === 403) {
    return new AppServerOperationError(
      403,
      "forbidden",
      "GitHub repository access denied",
      "GITHUB_ACCESS_DENIED",
      false,
    );
  }
  if (error.status === 404) {
    return new AppServerOperationError(
      404,
      "not_found",
      "GitHub repository or branch not found",
      "GITHUB_RESOURCE_NOT_FOUND",
      false,
    );
  }
  if (error.status >= 400 && error.status < 500 && error.status !== 408) {
    return new AppServerOperationError(
      error.status,
      "invalid_request",
      "GitHub rejected repository or branch validation",
      "GITHUB_VALIDATION_FAILED",
      false,
    );
  }
  return new AppServerOperationError(
    503,
    "server_unavailable",
    "GitHub repository validation is temporarily unavailable",
    "GITHUB_UNAVAILABLE",
    true,
  );
}
