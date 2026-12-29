import type {
  WorkspaceBootstrapMode,
  WorkspaceBootstrapRequest,
  WorkspaceBootstrapResult,
  WorkspaceBootstrapper,
  RepositoryContext,
} from "@legioncode/execution-engine/runtime";
import { z } from "zod";
import { ExecutionService } from "../../services/ExecutionService";
import type { Env } from "../../types/ai";
import type { SecureExecutionWorkspaceScope } from "../RuntimeWorkspaceScope";

type GitAction =
  | "git_status"
  | "git_clone"
  | "git_fetch"
  | "git_branch_switch"
  | "git_branch_create"
  | "git_branch_list"
  | "git_pull";

interface BuildBootstrapGuard {
  observeStatus(): Promise<string>;
  readonly issuance: "new" | "existing";
  assertActive(): Promise<void>;
  assertCanDispatch: () => void;
}

interface GitPluginResult {
  success: boolean;
  error?: string;
  output?: unknown;
}

interface GitExecutionClient {
  execute(
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
    options?: { scope?: SecureExecutionWorkspaceScope; assertCanDispatch?: () => void },
  ): Promise<unknown>;
}

interface NormalizedRepositoryContext {
  owner: string;
  repo: string;
  branch: string;
  repoIdentity: string;
  baseUrl?: string;
}

interface WorkspaceSyncCacheEntry {
  lastSyncedAt: number;
}

interface BranchAvailability {
  localExists: boolean;
  remoteExists: boolean;
}

const SAFE_REPOSITORY_SEGMENT_REGEX = /^[A-Za-z0-9._-]{1,100}$/;
const SAFE_BRANCH_REGEX = /^[A-Za-z0-9._/-]{1,200}$/;
const DEFAULT_SYNC_TTL_MS = 2 * 60 * 1000;
const CACHE_RETENTION_MULTIPLIER = 10;
const AUTH_FAILURE_PATTERNS = [
  /authentication failed/i,
  /could not read username/i,
  /http basic: access denied/i,
  /(?:http(?:\/[\d.]+)?|requested url returned error):?\s+401\b/i,
];
const REPOSITORY_FAILURE_PATTERNS = [
  /remote: .*denied to/i,
  /repository (?:.* )?not found/i,
  /(?:http(?:\/[\d.]+)?|requested url returned error):?\s+403\b/i,
];
const NOT_GIT_REPOSITORY_PATTERNS = [/not a git repository/i];
const BRANCH_MISSING_PATTERNS = [
  /pathspec .* did not match any file/i,
  /unknown revision or path/i,
];
const REMOTE_REF_MISSING_PATTERNS = [/couldn't find remote ref/i];
const REMOTE_MISSING_PATTERNS = [/no such remote/i];
const NO_TRACKING_PATTERNS = [/there is no tracking information/i];
const CLONE_DESTINATION_NOT_EMPTY_PATTERNS = [
  /destination path .* already exists and is not an empty directory/i,
];
const TRANSIENT_STATUS_FAILURE_PATTERNS = [
  /sandboxerror:\s*http error!\s*status:\s*5\d\d/i,
  /http error!\s*status:\s*5\d\d/i,
  /failed with http 5\d\d/i,
  /service unavailable/i,
  /upstream connect error/i,
  /econnrefused/i,
  /timed out/i,
  /failed to fetch/i,
  /network connection lost/i,
  /couldn't find a local dev session/i,
  /entrypoint of service .* to proxy to/i,
];
const GIT_STATUS_MAX_ATTEMPTS = 3;
const GIT_STATUS_RETRY_DELAY_MS = 250;
const workspaceSyncCache = new Map<string, WorkspaceSyncCacheEntry>();
const bootstrapInFlight = new Map<string, Promise<WorkspaceBootstrapResult>>();
const bootstrapQueues = new Map<string, Promise<void>>();
const gitStatusOutputSchema = z.object({
  branch: z.string(),
  headSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u).nullish(),
  verifiedBaseSha: z.string().nullish(),
  approvedBuildBase: z.string().optional(),
  files: z.array(z.unknown()),
  ahead: z.number().int().nonnegative().optional(),
  repoIdentity: z.string().min(1).nullish(),
  hasStaged: z.boolean(),
  hasUnstaged: z.boolean(),
  gitAvailable: z.boolean(),
});

export class WorkspaceBootstrapService implements WorkspaceBootstrapper {
  constructor(
    private executionClient: GitExecutionClient,
    private syncTtlMs: number = DEFAULT_SYNC_TTL_MS,
    private readonly workspaceScope: SecureExecutionWorkspaceScope,
    private readonly pinnedCheckout?: {
      readonly authorizedCommitId: string;
      readonly workingBranch: string;
    },
  ) {}

  static fromEnv(
    env: Env,
    sessionId: string,
    runId: string,
    userId?: string,
    workspaceScope?: SecureExecutionWorkspaceScope,
    executionService?: ExecutionService,
    pinnedCheckout?: {
      readonly authorizedCommitId: string;
      readonly workingBranch: string;
    },
  ): WorkspaceBootstrapService {
    if (!workspaceScope) {
      throw new Error("workspaceScope is required for workspace bootstrap");
    }
    const resolvedExecutionService =
      executionService ??
      new ExecutionService(env, sessionId, runId, userId, workspaceScope);
    return new WorkspaceBootstrapService(
      resolvedExecutionService,
      DEFAULT_SYNC_TTL_MS,
      workspaceScope,
      pinnedCheckout,
    );
  }

  async bootstrap(
    request: WorkspaceBootstrapRequest,
    build?: BuildBootstrapGuard,
  ): Promise<WorkspaceBootstrapResult> {
    if (build && (!this.pinnedCheckout || request.runId !== this.workspaceScope.runId ||
        (build.issuance !== "new" && build.issuance !== "existing")))
      return { status: "invalid-context" };
    const queueKey = buildBootstrapQueueKey(request, this.workspaceScope);
    // Serialize access to the root, but never share proof between Build claims.
    const inFlightKey = build ? undefined : JSON.stringify([queueKey, request.mode, this.pinnedCheckout]);
    const existingRequest = inFlightKey && bootstrapInFlight.get(inFlightKey);
    if (existingRequest) {
      return existingRequest;
    }

    const previousRequest = bootstrapQueues.get(queueKey) ?? Promise.resolve();
    const bootstrapRequest = previousRequest
      .catch(() => undefined)
      .then(() => this.bootstrapUncoalesced(request, undefined, build));
    const queueRequest = bootstrapRequest.then(
      () => undefined,
      () => undefined,
    );
    if (inFlightKey) bootstrapInFlight.set(inFlightKey, bootstrapRequest);
    bootstrapQueues.set(queueKey, queueRequest);
    try {
      return await bootstrapRequest;
    } finally {
      if (inFlightKey && bootstrapInFlight.get(inFlightKey) === bootstrapRequest) {
        bootstrapInFlight.delete(inFlightKey);
      }
      if (bootstrapQueues.get(queueKey) === queueRequest) {
        bootstrapQueues.delete(queueKey);
      }
    }
  }

  // A Plan proof belongs to this claim alone. Never share a cached or
  // in-flight bootstrap with another caller or inherit its setup authority.
  async preparePlan(
    request: WorkspaceBootstrapRequest,
    issuance: "new" | "existing",
    assertActive: () => Promise<void>,
    assertCanDispatch: () => void,
  ): Promise<WorkspaceBootstrapResult> {
    if (!this.pinnedCheckout || request.mode !== "read_only" ||
        request.runId !== this.workspaceScope.runId) return { status: "invalid-context" };
    await assertActive();
    const result = await this.bootstrapUncoalesced(request, { issuance, assertActive, assertCanDispatch });
    await assertActive();
    return result;
  }

  private async bootstrapUncoalesced(
    request: WorkspaceBootstrapRequest,
    plan?: { issuance: "new" | "existing"; assertActive: () => Promise<void>; assertCanDispatch: () => void },
    build?: BuildBootstrapGuard,
  ): Promise<WorkspaceBootstrapResult> {
    const guard = plan ?? build;
    const assertCanDispatch = guard?.assertCanDispatch;
    const bootstrapStartedAt = Date.now();
    let bootstrapResult: WorkspaceBootstrapResult | null = null;
    const bootstrapMode = request.mode;
    pruneWorkspaceSyncCache(this.syncTtlMs);
    const normalized = normalizeRepositoryContext(request.repositoryContext);
    if (!normalized) {
      bootstrapResult = {
        status: "invalid-context",
        message:
          "Repository context is missing or invalid. Select a repository and branch, then retry.",
        clonedDuringBootstrap: false,
      };
      this.logBootstrapTiming(
        request.runId,
        bootstrapResult,
        bootstrapStartedAt,
      );
      return bootstrapResult;
    }

    const cloneUrl = resolveCloneUrl(normalized);
    if (!cloneUrl) {
      bootstrapResult = {
        status: "invalid-context",
        message:
          "Repository URL is invalid. Re-select the repository and branch, then retry.",
        clonedDuringBootstrap: false,
      };
      this.logBootstrapTiming(
        request.runId,
        bootstrapResult,
        bootstrapStartedAt,
      );
      return bootstrapResult;
    }

    const cacheKey = buildWorkspaceSyncCacheKey(
      request.runId,
      normalized,
      bootstrapMode,
    );
    // Retained Build checkouts must never enter the startup-capable tool path.
    if (build?.issuance === "existing") {
      return this.verifyBuildStatus(build, normalized, false);
    }
    if (build) await build.assertActive();
    const statusResult = plan
      ? await this.executeGit("git_status", {}, request.runId, plan.assertCanDispatch)
      : await this.executeGitStatusWithRetry(request.runId, assertCanDispatch);
    if (!statusResult.success) {
      const statusError = statusResult.error ?? "Unable to check git status.";
      if (!matchesAny(statusError, NOT_GIT_REPOSITORY_PATTERNS)) {
        bootstrapResult = mapGitFailure(statusError);
        this.logBootstrapTiming(
          request.runId,
          bootstrapResult,
          bootstrapStartedAt,
        );
        return bootstrapResult;
      }

      if (guard) {
        if (guard.issuance !== "new" || !/^fatal: not a git repository(?: \(or any of the parent directories\): \.git)?$/i.test(statusError.trim()))
          return { status: "sync-failed" };
        await guard.assertActive();
      }
      const cloneResult = await this.executeGit(
        "git_clone",
        {
          url: cloneUrl,
          ...(this.pinnedCheckout
            ? { startPoint: this.pinnedCheckout.authorizedCommitId }
            : {}),
        },
        request.runId,
        assertCanDispatch,
      );
      if (!cloneResult.success) {
        const cloneError =
          cloneResult.error ?? "Failed to clone repository into workspace.";
        bootstrapResult = mapGitFailure(cloneError);
        this.logBootstrapTiming(
          request.runId,
          bootstrapResult,
          bootstrapStartedAt,
        );
        return bootstrapResult;
      }

      if (this.pinnedCheckout) {
        if (guard) await guard.assertActive();
        const pinnedResult = await this.executeGit(
          "git_branch_create",
          {
            branch: this.pinnedCheckout.workingBranch,
            startPoint: this.pinnedCheckout.authorizedCommitId,
          },
          request.runId,
          assertCanDispatch,
        );
        // A fresh branch must start at the pin. Only retained checkouts can be descendants.
        if (guard && pinnedResult.success) {
          if (build) return this.verifyBuildStatus(build, normalized, true);
          await guard.assertActive();
          const readback = await this.executeGit("git_status", {}, request.runId, assertCanDispatch);
          return this.verifyPinnedStatus(readback, normalized, true);
        }
        bootstrapResult = pinnedResult.success
          ? { status: "ready", clonedDuringBootstrap: true }
          : mapGitFailure(
              pinnedResult.error ??
                "Failed to create the isolated task branch from its authorized snapshot.",
            );
        this.logBootstrapTiming(
          request.runId,
          bootstrapResult,
          bootstrapStartedAt,
        );
        return bootstrapResult;
      }

      bootstrapResult = await this.syncBranch(
        cacheKey,
        normalized.branch,
        request.runId,
        bootstrapMode,
        true,
      );
      this.logBootstrapTiming(
        request.runId,
        bootstrapResult,
        bootstrapStartedAt,
      );
      return bootstrapResult;
    }

    if (plan || build) {
      const ready = this.verifyPinnedStatus(statusResult, normalized, false);
      if (!build || ready.status !== "ready") return ready;
      return this.verifyBuildStatus(build, normalized, false);
    }
    if (this.pinnedCheckout) {
      const verified = this.verifyPinnedStatus(statusResult, normalized, false, "ancestry");
      bootstrapResult = verified.status === "ready" ? verified
        : mapGitFailure("Could not verify the private checkout's repository, branch and base commit. Its files and branch were left unchanged.");
      this.logBootstrapTiming(request.runId, bootstrapResult, bootstrapStartedAt);
      return bootstrapResult;
    }
    const workspaceStatus = parseWorkspaceGitStatus(statusResult.output);
    if (
      isWorkspaceSyncCacheFresh(cacheKey, this.syncTtlMs) &&
      isMatchingWorkspaceStatus(workspaceStatus, normalized)
    ) {
      bootstrapResult = { status: "ready", clonedDuringBootstrap: false };
      this.logBootstrapTiming(
        request.runId,
        bootstrapResult,
        bootstrapStartedAt,
      );
      return bootstrapResult;
    }

    if (isMatchingWorkspaceRepository(workspaceStatus, normalized)) {
      const hasRunOwnedChanges =
        workspaceStatus.hasStaged ||
        workspaceStatus.hasUnstaged ||
        workspaceStatus.files.length > 0 ||
        (workspaceStatus.ahead ?? 0) > 0;
      if (hasRunOwnedChanges) {
        setWorkspaceSyncCache(cacheKey);
        bootstrapResult = {
          status: "ready",
          clonedDuringBootstrap: false,
        };
        this.logBootstrapTiming(
          request.runId,
          bootstrapResult,
          bootstrapStartedAt,
        );
        return bootstrapResult;
      }
    }

    if (!workspaceStatus) {
      bootstrapResult = mapGitFailure(
        "Invalid git status response from workspace.",
      );
      this.logBootstrapTiming(
        request.runId,
        bootstrapResult,
        bootstrapStartedAt,
      );
      return bootstrapResult;
    }

    if (workspaceStatus.branch !== normalized.branch) {
      console.log(
        `[workspace/bootstrap] run=${request.runId} branch-mismatch current=${workspaceStatus.branch} target=${normalized.branch}`,
      );
    }

    bootstrapResult = await this.syncBranch(
      cacheKey,
      normalized.branch,
      request.runId,
      bootstrapMode,
      false,
    );
    this.logBootstrapTiming(request.runId, bootstrapResult, bootstrapStartedAt);
    return bootstrapResult;
  }

  private async verifyBuildStatus(build: BuildBootstrapGuard, repository: NormalizedRepositoryContext,
    clonedDuringBootstrap: boolean): Promise<WorkspaceBootstrapResult> {
    const output = await build.observeStatus();
    return this.verifyPinnedStatus({ success: true, output }, repository, clonedDuringBootstrap,
      build.issuance === "existing" ? "approved" : "initial");
  }

  async recheckBuild(build: BuildBootstrapGuard, context: RepositoryContext): Promise<void> {
    const repository = normalizeRepositoryContext(context);
    if (!repository) throw new Error("Build repository unavailable");
    const output = await build.observeStatus();
    if (this.verifyPinnedStatus({ success: true, output }, repository, false, "approved").status !== "ready")
      throw new Error("Build HEAD is not approved for this checkout");
  }

  private verifyPinnedStatus(
    result: GitPluginResult,
    repository: NormalizedRepositoryContext,
    clonedDuringBootstrap: boolean,
    proof: "exact" | "ancestry" | "initial" | "approved" = "exact",
  ): WorkspaceBootstrapResult {
    const status = result.success ? parseWorkspaceGitStatus(result.output) : null;
    if (!this.pinnedCheckout || !isMatchingWorkspaceRepository(status, repository) ||
        !status.gitAvailable || status.branch !== this.pinnedCheckout.workingBranch || !status.headSha)
      return { status: "sync-failed" };
    const base = this.pinnedCheckout.authorizedCommitId;
    const exact = status.headSha === base;
    const ready = proof === "initial" || proof === "approved"
      ? status.approvedBuildBase === base && (proof === "approved" || exact)
      : exact || (proof === "ancestry" && status.verifiedBaseSha === base);
    return ready ? { status: "ready", clonedDuringBootstrap } : { status: "sync-failed" };
  }

  private async syncBranch(
    cacheKey: string,
    branch: string,
    runId: string,
    mode: WorkspaceBootstrapMode,
    clonedDuringBootstrap: boolean,
  ): Promise<WorkspaceBootstrapResult> {
    const shouldFetch = mode !== "read_only";
    const shouldPull = mode === "git_write" && !clonedDuringBootstrap;
    let branchExistsOnRemote: boolean | null = null;

    if (shouldFetch) {
      const fetchResult = await this.executeGit(
        "git_fetch",
        { remote: "origin" },
        runId,
      );
      if (!fetchResult.success) {
        const fetchError = fetchResult.error ?? "Failed to fetch from origin.";
        if (!matchesAny(fetchError, REMOTE_MISSING_PATTERNS)) {
          return mapGitFailure(fetchError);
        }
      }
    }

    let switchResult = await this.executeGit(
      "git_branch_switch",
      { branch },
      runId,
    );
    if (
      !switchResult.success &&
      !shouldFetch &&
      matchesAny(
        switchResult.error ?? "Failed to switch branch.",
        BRANCH_MISSING_PATTERNS,
      )
    ) {
      const fetchForMissingBranch = await this.executeGit(
        "git_fetch",
        { remote: "origin" },
        runId,
      );
      if (
        !fetchForMissingBranch.success &&
        !matchesAny(
          fetchForMissingBranch.error ?? "Failed to fetch from origin.",
          REMOTE_MISSING_PATTERNS,
        )
      ) {
        return mapGitFailure(
          fetchForMissingBranch.error ?? "Failed to fetch from origin.",
        );
      }
      switchResult = await this.executeGit(
        "git_branch_switch",
        { branch },
        runId,
      );
    }

    if (!switchResult.success) {
      const switchError = switchResult.error ?? "Failed to switch branch.";
      if (!matchesAny(switchError, BRANCH_MISSING_PATTERNS)) {
        return mapGitFailure(switchError);
      }

      const availability = await this.readBranchAvailability(branch, runId);
      if (availability) {
        branchExistsOnRemote = availability.remoteExists;
      }

      const createResult = await this.executeGit(
        "git_branch_create",
        { branch },
        runId,
      );
      if (!createResult.success) {
        return mapGitFailure(
          createResult.error ?? `Failed to create branch ${branch}.`,
        );
      }
    }

    if (shouldPull) {
      if (branchExistsOnRemote === false) {
        setWorkspaceSyncCache(cacheKey);
        return { status: "ready", clonedDuringBootstrap };
      }
      const pullResult = await this.executeGit(
        "git_pull",
        {
          remote: "origin",
          branch,
        },
        runId,
      );
      if (!pullResult.success) {
        const pullError =
          pullResult.error ?? "Failed to pull latest branch changes.";
        if (
          matchesAny(pullError, REMOTE_REF_MISSING_PATTERNS) ||
          matchesAny(pullError, REMOTE_MISSING_PATTERNS) ||
          matchesAny(pullError, NO_TRACKING_PATTERNS)
        ) {
          setWorkspaceSyncCache(cacheKey);
          return { status: "ready", clonedDuringBootstrap };
        }
        return mapGitFailure(pullError);
      }
    }

    setWorkspaceSyncCache(cacheKey);
    return { status: "ready", clonedDuringBootstrap };
  }

  private async readBranchAvailability(
    branch: string,
    runId: string,
  ): Promise<BranchAvailability | null> {
    const branchListResult = await this.executeGit(
      "git_branch_list",
      {},
      runId,
    );
    if (
      !branchListResult.success ||
      typeof branchListResult.output !== "string"
    ) {
      return null;
    }

    return parseBranchAvailability(branchListResult.output, branch);
  }

  private async executeGit(
    action: GitAction,
    payload: Record<string, unknown>,
    runId: string,
    assertCanDispatch?: () => void,
  ): Promise<GitPluginResult> {
    assertCanDispatch?.();
    const startedAt = Date.now();
    try {
      const result = await this.executionClient.execute(
        "git",
        action,
        payload,
        {
          scope: this.workspaceScope,
          ...(assertCanDispatch ? { assertCanDispatch } : {}),
        },
      );
      const parsedResult = toGitPluginResult(result);
      console.log(
        `[workspace/bootstrap/timing] run=${runId} action=${action} success=${parsedResult.success} elapsedMs=${Date.now() - startedAt}`,
      );
      return parsedResult;
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Workspace git execution failed.";
      console.log(
        `[workspace/bootstrap/timing] run=${runId} action=${action} success=false elapsedMs=${Date.now() - startedAt}`,
      );
      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  private async executeGitStatusWithRetry(
    runId: string,
    assertCanDispatch?: () => void,
  ): Promise<GitPluginResult> {
    let attempt = 1;
    const payload = this.pinnedCheckout ? { baseCommitSha: this.pinnedCheckout.authorizedCommitId } : {};
    let statusResult = await this.executeGit("git_status", payload, runId, assertCanDispatch);
    while (
      attempt < GIT_STATUS_MAX_ATTEMPTS &&
      isRetryableGitStatusFailure(statusResult.error)
    ) {
      const nextAttempt = attempt + 1;
      const delayMs = GIT_STATUS_RETRY_DELAY_MS * attempt;
      console.warn(
        `[workspace/bootstrap] run=${runId} retrying git_status after transient failure (attempt ${nextAttempt}/${GIT_STATUS_MAX_ATTEMPTS})`,
      );
      await sleep(delayMs);
      statusResult = await this.executeGit("git_status", payload, runId, assertCanDispatch);
      attempt = nextAttempt;
    }

    return statusResult;
  }

  private logBootstrapTiming(
    runId: string,
    result: WorkspaceBootstrapResult,
    startedAt: number,
  ): void {
    console.log(
      `[workspace/bootstrap/timing] run=${runId} status=${result.status} elapsedMs=${Date.now() - startedAt}`,
    );
  }
}

function buildBootstrapQueueKey(request: WorkspaceBootstrapRequest, scope: SecureExecutionWorkspaceScope): string {
  const runId = request.runId.trim();
  const context = request.repositoryContext;
  const owner = context.owner?.trim() ?? "";
  const repo = context.repo?.trim() ?? "";
  const branch = context.branch?.trim() || "main";
  const baseUrl = context.baseUrl?.trim() ?? "";
  return JSON.stringify([runId, scope.workspaceId, scope.root, scope.threadId, scope.turnId, scope.runAttemptId, owner, repo, branch, baseUrl]);
}

function buildWorkspaceSyncCacheKey(
  runId: string,
  context: NormalizedRepositoryContext,
  mode: WorkspaceBootstrapMode,
): string {
  return [
    runId,
    context.repoIdentity,
    context.branch,
    mode,
    context.baseUrl ?? "",
  ].join(":");
}

function isWorkspaceSyncCacheFresh(cacheKey: string, ttlMs: number): boolean {
  const cached = workspaceSyncCache.get(cacheKey);
  if (!cached) {
    return false;
  }
  return Date.now() - cached.lastSyncedAt < ttlMs;
}

function setWorkspaceSyncCache(cacheKey: string): void {
  workspaceSyncCache.set(cacheKey, { lastSyncedAt: Date.now() });
}

function pruneWorkspaceSyncCache(ttlMs: number): void {
  const maxAgeMs = ttlMs * CACHE_RETENTION_MULTIPLIER;
  const now = Date.now();
  for (const [key, entry] of workspaceSyncCache.entries()) {
    if (now - entry.lastSyncedAt > maxAgeMs) {
      workspaceSyncCache.delete(key);
    }
  }
}

function toGitPluginResult(result: unknown): GitPluginResult {
  if (!result || typeof result !== "object") {
    return {
      success: false,
      error: "Unexpected git plugin response.",
    };
  }

  const candidate = result as {
    success?: unknown;
    error?: unknown;
    output?: unknown;
  };
  if (typeof candidate.success !== "boolean") {
    return {
      success: false,
      error: "Invalid git plugin response shape.",
    };
  }

  return {
    success: candidate.success,
    error: readGitPluginErrorMessage(candidate.error),
    output: candidate.output,
  };
}

function readGitPluginErrorMessage(error: unknown): string | undefined {
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const candidate = error as { message?: unknown; code?: unknown };
  if (typeof candidate.message === "string" && candidate.message.length > 0) {
    return candidate.message;
  }
  if (typeof candidate.code === "string" && candidate.code.length > 0) {
    return candidate.code;
  }
  return undefined;
}

function parseWorkspaceGitStatus(
  output: unknown,
): z.infer<typeof gitStatusOutputSchema> | null {
  if (typeof output !== "string" || output.trim().length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(output) as unknown;
    const result = gitStatusOutputSchema.safeParse(parsed);
    if (!result.success) {
      console.warn(
        "[workspace/bootstrap] Invalid git status payload",
        result.error.flatten(),
      );
      return null;
    }
    return result.data;
  } catch {
    console.warn("[workspace/bootstrap] Failed to parse git status payload");
    return null;
  }
}

function mapGitFailure(error: string): WorkspaceBootstrapResult {
  if (matchesAny(error, AUTH_FAILURE_PATTERNS)) {
    return {
      status: "needs-auth",
      message:
        "GitHub could not authenticate this checkout. Check your GitHub connection in Settings.",
      clonedDuringBootstrap: false,
    };
  }

  return {
    status: "sync-failed",
    message: matchesAny(error, REPOSITORY_FAILURE_PATTERNS)
      ? "GitHub could not open this repository. Check the selected repository and its access in Git & worktrees."
      : sanitizeError(error),
    clonedDuringBootstrap: false,
  };
}

function isRetryableGitStatusFailure(error: string | undefined): boolean {
  if (!error) {
    return false;
  }
  return matchesAny(error, TRANSIENT_STATUS_FAILURE_PATTERNS);
}

async function sleep(durationMs: number): Promise<void> {
  if (durationMs <= 0) {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, durationMs));
}

function normalizeRepositoryContext(
  repositoryContext: RepositoryContext,
): NormalizedRepositoryContext | null {
  const owner = repositoryContext.owner?.trim() ?? "";
  const repo = repositoryContext.repo?.trim() ?? "";
  const branch = repositoryContext.branch?.trim() || "main";
  const baseUrl = repositoryContext.baseUrl?.trim();

  if (
    !SAFE_REPOSITORY_SEGMENT_REGEX.test(owner) ||
    !SAFE_REPOSITORY_SEGMENT_REGEX.test(repo) ||
    !SAFE_BRANCH_REGEX.test(branch)
  ) {
    return null;
  }

  return {
    owner,
    repo,
    branch,
    repoIdentity: buildRepoIdentity(owner, repo, baseUrl),
    baseUrl: baseUrl || undefined,
  };
}

function buildRepoIdentity(
  owner: string,
  repo: string,
  baseUrl?: string,
): string {
  const defaultHost = "github.com";
  if (!baseUrl) {
    return `${defaultHost}/${owner}/${repo}`.toLowerCase();
  }

  try {
    const parsed = new URL(baseUrl);
    return `${parsed.host}/${owner}/${repo}`.toLowerCase();
  } catch {
    return `${defaultHost}/${owner}/${repo}`.toLowerCase();
  }
}

function isMatchingWorkspaceRepository(
  workspaceStatus: z.infer<typeof gitStatusOutputSchema> | null,
  normalized: NormalizedRepositoryContext,
): workspaceStatus is z.infer<typeof gitStatusOutputSchema> {
  if (!workspaceStatus) {
    return false;
  }

  return workspaceStatus.repoIdentity === normalized.repoIdentity;
}

function isMatchingWorkspaceStatus(
  workspaceStatus: z.infer<typeof gitStatusOutputSchema> | null,
  normalized: NormalizedRepositoryContext,
): workspaceStatus is z.infer<typeof gitStatusOutputSchema> {
  return (
    isMatchingWorkspaceRepository(workspaceStatus, normalized) &&
    workspaceStatus.branch === normalized.branch
  );
}

function resolveCloneUrl(context: NormalizedRepositoryContext): string | null {
  if (!context.baseUrl) {
    return `https://github.com/${context.owner}/${context.repo}.git`;
  }

  try {
    const parsed = new URL(context.baseUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }

    const cleanedPath = parsed.pathname
      .replace(/\/+$/g, "")
      .replace(/\.git$/i, "");

    if (!cleanedPath || cleanedPath === "/") {
      return null;
    }

    return `${parsed.origin}${cleanedPath}.git`;
  } catch {
    return null;
  }
}

function sanitizeError(error: string): string {
  const trimmed = error.trim();
  if (matchesAny(trimmed, CLONE_DESTINATION_NOT_EMPTY_PATTERNS)) {
    return "Workspace initialization conflict: existing non-repository files blocked clone. Retry to reinitialize the workspace.";
  }
  if (matchesAny(trimmed, TRANSIENT_STATUS_FAILURE_PATTERNS)) {
    return "Git service is temporarily unavailable. Please retry in a few seconds.";
  }
  return trimmed.length > 0
    ? trimmed
    : "Workspace synchronization failed due to an unknown git error.";
}

function matchesAny(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

function parseBranchAvailability(
  rawBranchList: string,
  targetBranch: string,
): BranchAvailability {
  const normalizedTarget = targetBranch.trim();
  const localCandidates = new Set<string>();
  const remoteCandidates = new Set<string>();

  rawBranchList
    .split("\n")
    .map((line) => line.trim().replace(/^\*\s*/, ""))
    .filter(Boolean)
    .forEach((entry) => {
      if (entry.includes(" -> ")) {
        return;
      }
      if (entry.startsWith("remotes/")) {
        const [, remoteName, ...rest] = entry.split("/");
        if (!remoteName || rest.length === 0) {
          return;
        }
        const branchName = rest.join("/");
        remoteCandidates.add(branchName);
        return;
      }
      localCandidates.add(entry);
    });

  return {
    localExists: localCandidates.has(normalizedTarget),
    remoteExists: remoteCandidates.has(normalizedTarget),
  };
}
