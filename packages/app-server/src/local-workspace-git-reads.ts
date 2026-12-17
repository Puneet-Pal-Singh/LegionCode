import { randomUUID } from "node:crypto";
import type { DefaultGitService } from "@repo/git-service";
import {
  buildDiffContentFromPatch,
  buildGitStatusResponse,
  type DiffContent,
  type GitStatusReady,
} from "@repo/shared-types";
import { appServerJsonByteLength, type WorkspaceId } from "@repo/platform-protocol";
import { isReservedNativeWorkspacePath } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import {
  LocalWorkspaceGitDiffParamsSchema,
  LocalWorkspaceGitComparisonRefsParamsSchema,
  type LocalWorkspaceGitComparisonRefsResult,
  LocalWorkspaceGitStatusParamsSchema,
  LocalWorkspaceWorktreesParamsSchema,
  LocalWorkspaceWorktreesResultSchema,
  type LocalWorkspaceGitDiffParams,
  type LocalWorkspaceGitStatusParams,
  type LocalWorkspaceWorktreesParams,
  type LocalWorkspaceWorktreesResult,
} from "./protocol.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { readGrantedLinkedWorktrees, type WorktreeInventoryOptions } from "./local-workspace-worktrees.js";
import { AppServerOperationError } from "./server.js";

type ReadGit = Pick<DefaultGitService, "getStatus" | "getDiff" | "getFileLineCounts" | "getUntrackedFileDiff" | "resolveBranchReviewBase" | "getBranchReviewFiles" | "listBranchReviewRefs"> &
  Partial<Pick<DefaultGitService, "listWorktrees">>;

/** Trusted held-root owner; no client-supplied filesystem root or Run identity. */
export interface LocalWorkspaceGitReadBinding {
  readonly filesystemRoot: string;
  readonly grantScope: string;
  readonly signal: AbortSignal;
  readonly worktreeBinding?: LocalWorkspaceExecutionBinding;
  assertCurrent(): Promise<void>;
  /** Fresh grant/physical identity check after the original held root closes. */
  authorizeResult(): Promise<void>;
  createGit(signal: AbortSignal): Promise<ReadGit>;
  /** Resolves only after every original native loan has positively closed. */
  close(): Promise<void>;
}

type ComparisonSnapshot = {
  workspaceId: WorkspaceId;
  grantScope: string;
  ref?: string;
  commit: string;
  untrackedPaths: ReadonlySet<string>;
};
const MAX_COMPARISON_SNAPSHOTS = 64;

type ReadOperation = { binding?: LocalWorkspaceGitReadBinding; cleanupUnknown: boolean };
const retainedReadOwners = new Set<LocalWorkspaceGitReads>();
const MAX_READS = 4;
const MAX_FILES = 200;
const MAX_COMPARISON_FILES = 2_000;
const MAX_PATCH_BYTES = 64 * 1024;
const MAX_PATCH_LINES = 4_096;
const MAX_RESULT_BYTES = 512 * 1024;
const READ_TIMEOUT_MS = 15_000;

/** Observational current-workspace queries, separate from immutable Turn review. */
export class LocalWorkspaceGitReads {
  private readonly operations = new Set<ReadOperation>();
  private readonly comparisons = new Map<string, ComparisonSnapshot>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly controller = new AbortController();
  private stopping = false;
  private cleanupUnknown = false;
  private shutdownPromise?: Promise<void>;
  readonly listWorktrees?: (input: LocalWorkspaceWorktreesParams) => Promise<LocalWorkspaceWorktreesResult>;

  constructor(
    private readonly bindWorkspace: (workspaceId: WorkspaceId) => Promise<LocalWorkspaceGitReadBinding>,
    worktreeInventory?: WorktreeInventoryOptions,
  ) {
    if (!worktreeInventory) return;
    this.listWorktrees = async (input) => {
      const params = LocalWorkspaceWorktreesParamsSchema.parse(input);
      const result = await this.read(params.workspaceId, (git, binding, _check, signal) => {
        const source = binding.worktreeBinding;
        const listWorktrees = git.listWorktrees;
        if (!source || !listWorktrees || source.workspace.workspaceId !== params.workspaceId ||
            source.workspace.grantedAt !== params.grantedAt) throw unavailable("workspace_worktree_inventory_unavailable");
        return readGrantedLinkedWorktrees(worktreeInventory, source, signal,
          () => listWorktrees({ workspaceRoot: source.filesystemRoot }));
      }, (observed) => observed.authorizeResult());
      return LocalWorkspaceWorktreesResultSchema.parse(result.result);
    };
  }

  comparisonRefs(input: { workspaceId: WorkspaceId }): Promise<LocalWorkspaceGitComparisonRefsResult> {
    const { workspaceId } = LocalWorkspaceGitComparisonRefsParamsSchema.parse(input);
    return this.read(workspaceId, async (git, binding) => {
      const result = await git.listBranchReviewRefs({ filesystemRoot: binding.filesystemRoot });
      while (appServerJsonByteLength(result) > MAX_RESULT_BYTES) {
        result.refs = result.refs.slice(0, Math.ceil(result.refs.length / 2));
        result.truncated = true;
      }
      return result;
    });
  }

  status(input: LocalWorkspaceGitStatusParams): Promise<GitStatusReady> {
    const params = LocalWorkspaceGitStatusParamsSchema.parse(input);
    return this.read(params.workspaceId, async (git, binding, check) => {
      const workspace = { filesystemRoot: binding.filesystemRoot };
      const status = await git.getStatus({ workspaceRoot: binding.filesystemRoot });
      await check();
      const entries = status.entries.filter((entry) => !isReservedNativeWorkspacePath(entry.path));
      const branch = params.comparison === "branch";
      const result = buildGitStatusResponse({
        ...status, entries: branch ? entries.filter((entry) => entry.kind === "untracked") : entries,
      }, null, null);
      if (!branch && result.files.length > MAX_FILES) throw oversized();
      // Listing changed paths must not wait on a pair of Git processes for
      // every untracked file. Their patches are read when selected.
      const tracked = result.files.filter((file) => file.status !== "untracked");
      if (tracked.length < result.files.length) result.lineCountsPartial = true;
      if (tracked.length) {
        const counts = await git.getFileLineCounts({
          workspace,
          paths: tracked.map((file) => file.path),
        });
        await check();
        const byPath = new Map(counts.map((count) => [count.path, count]));
        for (const file of tracked) {
          const count = byPath.get(file.path);
          if (count) { file.additions = count.additions; file.deletions = count.deletions; }
        }
      }
      if (branch) {
        result.comparisonTruncated = result.files.length > MAX_COMPARISON_FILES;
        result.files = result.files.slice(0, MAX_COMPARISON_FILES);
        const base = await git.resolveBranchReviewBase(workspace, status.branch.oid, params.comparisonRef);
        await check();
        if (!base) throw noComparisonBase();
        const changes = await git.getBranchReviewFiles(workspace, base.commit);
        await check();
        result.comparisonBase = base.ref;
        const untrackedPaths = new Set(result.files.map((file) => file.path));
        result.comparisonSnapshot = this.rememberComparison({
          workspaceId: params.workspaceId, grantScope: binding.grantScope, ref: params.comparisonRef,
          commit: base.commit, untrackedPaths,
        });
        for (const { path, status, additions, deletions } of changes) {
          if (isReservedNativeWorkspacePath(path) || untrackedPaths.has(path)) continue;
          if (result.files.length >= MAX_COMPARISON_FILES) {
            result.comparisonTruncated = true;
            break;
          }
          result.files.push({
            path, additions, deletions, isStaged: false,
            status: status === "added" || status === "deleted" ? status : "modified",
          });
        }
        while (appServerJsonByteLength(result) > MAX_RESULT_BYTES && result.files.length > 1) {
          result.files = result.files.slice(0, Math.ceil(result.files.length / 2));
          result.comparisonTruncated = true;
        }
      }
      assertResultBudget(result);
      return result;
    });
  }

  diff(input: LocalWorkspaceGitDiffParams): Promise<DiffContent> {
    const params = LocalWorkspaceGitDiffParamsSchema.parse(input);
    if (isReservedNativeWorkspacePath(params.path)) {
      return Promise.reject(new AppServerOperationError(
        400, "invalid_request", "Reserved workspace paths cannot be reviewed", "workspace_git_reserved_path", false,
      ));
    }
    return this.read(params.workspaceId, async (git, binding, check) => {
      if (params.comparison && params.staged)
        throw new AppServerOperationError(400, "invalid_request", "Branch comparisons include the working tree", "workspace_git_invalid_comparison", false);
      const patch = await this.readPatch(git, binding, check, params);
      if (new TextEncoder().encode(patch).byteLength > MAX_PATCH_BYTES || patch.split("\n").length > MAX_PATCH_LINES) {
        throw oversized();
      }
      const result = patch.length ? buildDiffContentFromPatch(patch, params.path) : {
        oldPath: params.path, newPath: params.path, hunks: [],
        isBinary: false, isNewFile: false, isDeleted: false,
      };
      if (!result) throw unavailable();
      assertResultBudget(result);
      return result;
    });
  }

  private rememberComparison(snapshot: ComparisonSnapshot): string {
    const existing = [...this.comparisons].find(([, value]) =>
      value.workspaceId === snapshot.workspaceId && value.grantScope === snapshot.grantScope &&
      value.ref === snapshot.ref && value.commit === snapshot.commit,
    );
    const key = existing?.[0] ?? randomUUID();
    this.comparisons.delete(key);
    if (this.comparisons.size >= MAX_COMPARISON_SNAPSHOTS) {
      const oldest = this.comparisons.keys().next();
      if (!oldest.done) this.comparisons.delete(oldest.value);
    }
    this.comparisons.set(key, snapshot);
    return key;
  }

  private async readPatch(
    git: ReadGit, binding: LocalWorkspaceGitReadBinding, check: () => Promise<void>, params: LocalWorkspaceGitDiffParams,
  ): Promise<string> {
    const workspace = { filesystemRoot: binding.filesystemRoot };
    const readStatus = () => git.getStatus({ workspaceRoot: binding.filesystemRoot, path: params.path });
    const isUntracked = (status: Awaited<ReturnType<typeof readStatus>>) =>
      status.entries.some((entry) => entry.path === params.path && entry.kind === "untracked");
    const readUntracked = async () => {
      await check();
      const diff = await git.getUntrackedFileDiff({ workspace, path: params.path });
      if (!diff) throw unavailable();
      return diff.patch;
    };

    let baseCommit: string | undefined;
    let checkedStatus = false;
    if (params.comparisonSnapshot) {
      const snapshot = this.comparisons.get(params.comparisonSnapshot);
      if (!snapshot || snapshot.workspaceId !== params.workspaceId || snapshot.grantScope !== binding.grantScope ||
          snapshot.ref !== params.comparisonRef) {
        throw new AppServerOperationError(409, "invalid_request", "Refresh to reload the branch comparison", "workspace_git_comparison_expired", false);
      }
      baseCommit = snapshot.commit;
      if (snapshot.untrackedPaths.has(params.path)) {
        const status = await readStatus();
        checkedStatus = true;
        if (isUntracked(status)) return readUntracked();
        await check();
      }
    } else if (params.comparison === "branch") {
      const status = await readStatus();
      checkedStatus = true;
      await check();
      const base = await git.resolveBranchReviewBase(workspace, status.branch.oid, params.comparisonRef);
      if (!base) throw noComparisonBase();
      if (isUntracked(status)) return readUntracked();
      baseCommit = base.commit;
      await check();
    }

    const { patch } = await git.getDiff({ workspace, paths: [params.path], staged: params.staged ?? false, baseCommit });
    if (patch || params.staged || checkedStatus) return patch;
    await check();
    return isUntracked(await readStatus()) ? readUntracked() : "";
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    this.controller.abort("Local workspace Git reads are shutting down");
    this.shutdownPromise = Promise.allSettled([...this.pending]).then(() => {
      if (this.cleanupUnknown || this.operations.size) throw unavailable("workspace_git_cleanup_unconfirmed");
    });
    return this.shutdownPromise;
  }

  private read<T>(workspaceId: WorkspaceId, operation: (
    git: ReadGit, binding: LocalWorkspaceGitReadBinding, check: () => Promise<void>, signal: AbortSignal,
  ) => Promise<T>, authorizeResult?: (result: T) => Promise<void>): Promise<T> {
    if (this.stopping || this.cleanupUnknown) return Promise.reject(unavailable());
    if (this.operations.size >= MAX_READS) return Promise.reject(unavailable("workspace_git_busy"));
    const owner: ReadOperation = { cleanupUnknown: false };
    this.operations.add(owner);
    const deadline = AbortSignal.timeout(READ_TIMEOUT_MS);
    // Register the original operation before invoking any asynchronous binding.
    const pending = Promise.resolve().then(async () => {
      try {
        owner.binding = await this.bindWorkspace(workspaceId);
        const binding = owner.binding;
        const signal = AbortSignal.any([binding.signal, this.controller.signal, deadline]);
        const check = async () => {
          signal.throwIfAborted();
          await binding.assertCurrent();
          signal.throwIfAborted();
        };
        let result: T;
        try {
          await check();
          const git = await binding.createGit(signal);
          await check();
          result = await operation(git, binding, check, signal);
          await check();
        } finally {
          try { await binding.close(); }
          catch {
            owner.cleanupUnknown = this.cleanupUnknown = true;
            retainedReadOwners.add(this);
            throw unavailable("workspace_git_cleanup_unconfirmed");
          }
        }
        await binding.authorizeResult();
        await authorizeResult?.(result);
        signal.throwIfAborted();
        return result;
      } catch (error) {
        if (error instanceof AppServerOperationError) throw error;
        throw unavailable();
      } finally {
        if (!owner.cleanupUnknown) this.operations.delete(owner);
      }
    });
    this.pending.add(pending);
    void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
    return pending;
  }
}

function unavailable(code = "workspace_git_unavailable"): AppServerOperationError {
  return new AppServerOperationError(503, "server_unavailable", "Workspace Git review is unavailable", code, false);
}

function noComparisonBase(): AppServerOperationError {
  return new AppServerOperationError(400, "invalid_request", "No comparison base branch is available", "workspace_git_no_base", false);
}

function oversized(): AppServerOperationError {
  return new AppServerOperationError(413, "invalid_request", "Workspace Git review exceeds its read limit", "workspace_git_too_large", false);
}

function assertResultBudget(result: unknown): void {
  if (appServerJsonByteLength(result) > MAX_RESULT_BYTES) throw oversized();
}
