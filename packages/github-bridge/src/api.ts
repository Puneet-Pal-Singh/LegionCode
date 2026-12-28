/**
 * GitHub API Client
 *
 * Provides a type-safe wrapper around the GitHub REST API
 * for repository operations, file access, and PR management.
 */

export interface Repository {
  id: number;
  name: string;
  full_name: string;
  owner: {
    login: string;
    avatar_url: string;
  };
  description: string | null;
  private: boolean;
  html_url: string;
  clone_url: string;
  default_branch: string;
  stargazers_count: number;
  language: string | null;
  updated_at: string;
}

export interface Branch {
  name: string;
  commit: {
    sha: string;
    url: string;
  };
  protected: boolean;
}

export interface GitCommit {
  sha: string;
  tree: {
    sha: string;
    url: string;
  };
}

export interface FileContent {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: "file" | "dir";
  content?: string;
  encoding?: string;
  html_url: string;
  download_url: string | null;
}

export interface PullRequest {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  merged_at: string | null;
  html_url: string;
  head: {
    ref: string;
    sha: string;
  };
  base: {
    ref: string;
    sha: string;
    repo?: { id: number } | null;
  };
  user: {
    login: string;
    avatar_url: string;
  };
  created_at: string;
  updated_at: string;
}

/** Only locally composed text is safe to return through both Git surfaces. */
export class PullRequestStateError extends Error {}

export class GitHubAPIError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly rateLimited: boolean,
  ) {
    super(message);
    this.name = "GitHubAPIError";
  }
}

export interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility: "public" | "private" | null;
}

export interface CreatePullRequestParams {
  draft?: boolean;
  title: string;
  body?: string;
  head: string;
  base: string;
}

const MAX_GITHUB_PER_PAGE = 100;
const DEFAULT_BRANCHES_PER_PAGE = 100;
const MAX_BRANCH_PAGES = 10;

export class GitHubAPIClient {
  private accessToken: string;
  private baseUrl = "https://api.github.com";

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "LegionCode-GitHub-Bridge/0.1.0",
        "Content-Type": "application/json",
        ...options.headers,
      },
    });

    if (!response.ok) {
      const error = await response.text();
      const rateLimited = response.status === 429 || (
        response.status === 403 && (
          response.headers.get("x-ratelimit-remaining") === "0" ||
          response.headers.has("retry-after") ||
          /(?:api rate limit exceeded|secondary rate limit|abuse detection)/i.test(error)
        )
      );
      throw new GitHubAPIError(
        response.status,
        `GitHub API error (${response.status}): ${error}`,
        rateLimited,
      );
    }

    return response.json();
  }

  /**
   * List repositories for the authenticated user
   */
  async listRepositories(
    type: "all" | "owner" | "member" = "all",
    sort: "created" | "updated" | "pushed" | "full_name" = "updated",
    perPage: number = 30,
    page: number = 1,
  ): Promise<Repository[]> {
    if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid repository page");
    return this.request(
      `/user/repos?type=${type}&sort=${sort}&per_page=${normalizePageSize(perPage)}&page=${page}`,
    );
  }

  /**
   * List branches for a repository
   */
  async listBranches(
    owner: string,
    repo: string,
    perPage: number = DEFAULT_BRANCHES_PER_PAGE,
  ): Promise<Branch[]> {
    const safePerPage = normalizePageSize(perPage);
    const branches: Branch[] = [];

    for (let page = 1; page <= MAX_BRANCH_PAGES; page += 1) {
      const pageBranches = await this.request<Branch[]>(
        `/repos/${owner}/${repo}/branches?per_page=${safePerPage}&page=${page}`,
      );
      branches.push(...pageBranches);
      if (pageBranches.length < safePerPage) {
        break;
      }
    }

    return branches;
  }

  /**
   * Get repository metadata.
   */
  async getRepository(owner: string, repo: string): Promise<Repository> {
    return this.request(`/repos/${owner}/${repo}`);
  }

  /**
   * Get repository contents
   */
  async getContents(
    owner: string,
    repo: string,
    path: string = "",
    ref?: string,
  ): Promise<FileContent | FileContent[]> {
    const query = ref ? `?ref=${ref}` : "";
    return this.request(`/repos/${owner}/${repo}/contents/${path}${query}`);
  }

  /**
   * Get a single file's content
   */
  async getFileContent(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<string> {
    const query = ref ? `?ref=${ref}` : "";
    const response = await this.request<FileContent>(
      `/repos/${owner}/${repo}/contents/${path}${query}`,
    );

    if (response.encoding === "base64" && response.content) {
      // Decode base64 content
      const binaryString = atob(response.content);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    }

    return response.content || "";
  }

  /**
   * Get repository tree recursively
   */
  async getTree(
    owner: string,
    repo: string,
    sha: string = "HEAD",
  ): Promise<
    Array<{ path: string; type: string; sha: string; size?: number }>
  > {
    const encodedSha = encodeURIComponent(sha);
    const response = await this.request<{
      tree: Array<{ path: string; type: string; sha: string; size?: number }>;
    }>(`/repos/${owner}/${repo}/git/trees/${encodedSha}?recursive=1`);

    return response.tree;
  }

  /** Create only unreferenced objects. A separate approval owner controls ref creation. */
  async createReviewedCommit(
    repositoryId: number, base: { sha: string; tree: string }, expectedTree: string,
    files: readonly { path: string; content: string }[],
    author: { name: string; email: string; date: string }, message: string, signal: AbortSignal,
  ): Promise<string> {
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0 || !files.length ||
        ![base.tree, base.sha, expectedTree].every(value => /^[a-f0-9]{40}$/u.test(value)) ||
        expectedTree === base.tree) throw new Error("Invalid reviewed GitHub snapshot");
    // Use the Worker transport's manual redirect mode. request() rejects every
    // non-2xx response, so a redirect cannot forward a credential or a write.
    const root = `/repositories/${repositoryId}/git`;
    const tree = await this.request<{ sha: string }>(root + "/trees", {
      method: "POST", redirect: "manual", signal,
      body: JSON.stringify({ base_tree: base.tree,
        tree: files.map(({ path, content }) => ({ path, content, mode: "100644", type: "blob" })) }),
    });
    if (tree.sha !== expectedTree) throw new Error("GitHub tree differs from the reviewed snapshot");
    const commit = await this.request<GitCommit & { parents: { sha: string }[] }>(root + "/commits", {
      method: "POST", redirect: "manual", signal,
      body: JSON.stringify({ message, tree: expectedTree, parents: [base.sha], author, committer: author }),
    });
    if (commit.tree.sha !== expectedTree || commit.parents.length !== 1 || commit.parents[0]?.sha !== base.sha ||
        !/^[a-f0-9]{40}$/u.test(commit.sha)) throw new Error("GitHub commit verification failed");
    return commit.sha;
  }

  /**
   * Create a new branch
   */
  async createBranch(
    owner: string,
    repo: string,
    branch: string,
    baseSha: string,
  ): Promise<void> {
    await this.request(`/repos/${owner}/${repo}/git/refs`, {
      method: "POST",
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: baseSha,
      }),
    });
  }

  /**
   * Get the SHA of a branch
   */
  async getBranchSha(
    owner: string,
    repo: string,
    branch: string,
  ): Promise<string> {
    const encodedBranch = encodeURIComponent(branch);
    const response = await this.request<{ object: { sha: string } }>(
      `/repos/${owner}/${repo}/git/ref/heads/${encodedBranch}`,
    );
    return response.object.sha;
  }

  /**
   * Resolve an immutable commit and its root tree. Callers must first
   * authenticate the repository lookup with this same client so a user cannot
   * capture provenance for a repository they are not authorized to access.
   */
  async getCommit(
    owner: string,
    repo: string,
    commitSha: string,
  ): Promise<GitCommit> {
    const encodedSha = encodeURIComponent(commitSha);
    return await this.request<GitCommit>(
      `/repos/${owner}/${repo}/git/commits/${encodedSha}`,
    );
  }

  /**
   * Create a pull request
   */
  async createPullRequest(
    owner: string,
    repo: string,
    params: CreatePullRequestParams,
    expectedHead: string | null,
  ): Promise<PullRequest> {
    if (!expectedHead || params.head === params.base) {
      throw new PullRequestStateError("Choose a committed branch distinct from the PR base.");
    }
    if (await this.getBranchSha(owner, repo, params.head) !== expectedHead) {
      throw new PullRequestStateError("The published branch differs from the workspace HEAD. Check the remote before creating a PR.");
    }
    const matching = () => this.listPullRequests(owner, repo, "open", {
      head: params.head, base: params.base, perPage: 1,
    }).then(([pr]) => pr);
    const existing = await matching();
    if (existing) {
      throw new PullRequestStateError(`PR #${existing.number} already targets this base from this branch. Inspect it before continuing.`);
    }
    let pr: PullRequest;
    try {
      pr = await this.request<PullRequest>(`/repos/${owner}/${repo}/pulls`, {
        method: "POST",
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      // GitHub may have accepted a write even when its response never arrived.
      // A racing author's PR must never be claimed as our own.
      const found = await matching().catch(() => undefined);
      throw new PullRequestStateError(found
        ? `PR #${found.number} exists for this branch and base. Inspect it before continuing. Creation was not confirmed.`
        : "PR creation was not confirmed. Check repository access, published refs and open PRs before retrying.");
    }
    if (pr.head.sha !== expectedHead || pr.head.ref !== params.head ||
        pr.base.ref !== params.base || pr.draft !== (params.draft ?? false)) {
      throw new PullRequestStateError(`GitHub created PR #${pr.number} with unexpected branch or draft state. Inspect it before continuing. Do not create another PR.`);
    }
    return pr;
  }

  /**
   * List pull requests for a repository
   */
  async listPullRequests(
    owner: string,
    repo: string,
    state: "open" | "closed" | "all" = "open",
    options: {
      head?: string;
      base?: string;
      perPage?: number;
    } = {},
  ): Promise<PullRequest[]> {
    const query = new URLSearchParams();
    query.set("state", state);
    query.set(
      "per_page",
      String(normalizePageSize(options.perPage ?? DEFAULT_BRANCHES_PER_PAGE)),
    );
    if (options.base) query.set("base", options.base);
    if (options.head) {
      query.set("head", `${owner}:${options.head}`);
    }
    return this.request(`/repos/${owner}/${repo}/pulls?${query.toString()}`);
  }

  /**
   * Get a single pull request
   */
  async getPullRequest(
    owner: string,
    repo: string,
    number: number,
    signal?: AbortSignal,
  ): Promise<PullRequest> {
    return this.request(`/repos/${owner}/${repo}/pulls/${number}`, { signal, redirect: "manual" });
  }

  async updatePullRequest(owner: string, repo: string, number: number,
    changes: { title?: string; body?: string; base?: string; state?: "open" | "closed" }, signal: AbortSignal) {
    return this.request<PullRequest>(`/repos/${owner}/${repo}/pulls/${number}`, {
      method: "PATCH", redirect: "manual", signal, body: JSON.stringify(changes),
    });
  }

  async mergePullRequest(owner: string, repo: string, number: number,
    expectedHeadSha: string, method: "merge" | "squash" | "rebase", signal: AbortSignal) {
    return this.request<{ merged: boolean; sha: string }>(`/repos/${owner}/${repo}/pulls/${number}/merge`, {
      method: "PUT", redirect: "manual", signal,
      body: JSON.stringify({ sha: expectedHeadSha, merge_method: method }),
    });
  }

  /**
   * List email addresses for the authenticated user.
   */
  async listEmails(signal?: AbortSignal): Promise<GitHubEmail[]> {
    return this.request("/user/emails?per_page=100", { signal, redirect: "manual" });
  }
}

function normalizePageSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_BRANCHES_PER_PAGE;
  }
  return Math.min(MAX_GITHUB_PER_PAGE, Math.floor(value));
}
