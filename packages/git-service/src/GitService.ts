import { LocalWorkspaceGrantSchema, RunIdSchema } from "@repo/platform-protocol";

import { listReviewRefs, readBranchReviewFiles, resolveReviewBase } from "./branch-review.js";
import { COMMIT_HOOK_FAILURE } from "./commit-hook.js";
import type { GitCommandExecutor } from "./executor.js";
import { readStagedSelection, selectionConflict, validateSelection } from "./staged-selection.js";
import { readGitRepositoryHead } from "./repository-head.js";
import { listGitWorktrees, createGitWorktree, removeGitWorktree } from "./worktrees.js";
import { readGitRepositoryMetadataPaths } from "./repository-metadata.js";
import { DEFAULT_GIT_COMMAND_TIMEOUT_MS } from "./executor.js";
import { createGitCommandFailedError, GitServiceError } from "./errors.js";
import {
  validateBranchNamePolicy,
  validateBranchWithGit,
  validateRemoteName,
} from "./refs.js";
import {
  GIT_STATUS_PORCELAIN_V2_ARGS,
  parsePorcelainV2Status,
} from "./status.js";
import {
  captureGitWorkspaceSnapshot,
  diffGitWorkspaceSnapshots,
  exportGitWorkspaceSnapshotPatch,
} from "./snapshot.js";
import type {
  GitBranchValidationInput,
  GitBranchValidationResult,
  GitBranchInput,
  GitBranchListInput,
  GitBranchListResult,
  GitBranchResult,
  GitCapturePatchInput,
  GitConfigValueInput,
  GitCommitInput,
  GitCommitResult,
  GitDiffInput,
  GitDiffResult,
  GitFetchInput,
  GitFileLineCount,
  GitFileLineCountsInput,
  GitFilesystemContext,
  GitReadFilesystemContext,
  GitReadStatusInput,
  GitPatchCaptureResult,
  GitPullInput,
  GitPushInput,
  GitPushResult,
  GitRepoIdentityInput,
  GitRepositoryProbeInput,
  GitRepositoryProbeResult,
  GitRepositoryHead,
  GitRepositoryMetadataPaths,
  GitSnapshotDiffInput,
  GitSnapshotInput,
  GitSnapshotPatchInput,
  GitSnapshotPatchResult,
  GitWorkspaceSnapshot,
  GitStageInput,
  GitStatusInput,
  GitStatusResult,
  GitUntrackedFileDiffResult,
  GitUntrackedFileInput,
  GitWorktreeCreateInput,
  GitWorktreeRemoveInput,
  GitWorktreeListInput,
  GitWorktreeEntry,
  GitWorktreeExecutionOwner,
} from "./types.js";
import {
  validateExplicitRepoPaths,
  validateRepoRelativePath,
  validateWorkspaceRoot,
} from "./validation.js";

const LIVE_DIFF_ARGS = [
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;
const GIT_COMMIT_MESSAGE_PATTERN = /[\0\r\n]/u;
const BRANCH_PATHSPEC_MISSING_PATTERN =
  /pathspec .* did not match any file(?:\(s\))? known to git/i;
const GIT_OBJECT_ID_PATTERN = /^[a-f0-9]{40,64}$/u;

export class DefaultGitService {
  constructor(
    private readonly executor: GitCommandExecutor,
    private readonly worktreeOwner?: GitWorktreeExecutionOwner,
  ) {}

  createWorktree(input: GitWorktreeCreateInput): Promise<GitWorktreeEntry> {
    return createGitWorktree(this.worktreeOwner, input);
  }

  removeWorktree(input: GitWorktreeRemoveInput): Promise<void> {
    return removeGitWorktree(this.worktreeOwner, input);
  }

  listWorktrees(input: GitWorktreeListInput): Promise<readonly GitWorktreeEntry[]> {
    return listGitWorktrees(this.worktreeOwner, input);
  }

  readRepositoryHead(input: GitStatusInput): Promise<GitRepositoryHead> {
    return readGitRepositoryHead(this.executor, input);
  }

  readRepositoryMetadataPaths(input: GitRepositoryProbeInput): Promise<GitRepositoryMetadataPaths> {
    return readGitRepositoryMetadataPaths(this.executor, input);
  }

  /** Compare exact commits, never a moving branch or a replacement object. */
  async containsCommit(workspace: GitReadFilesystemContext, head: string, base: string): Promise<boolean> {
    if (![40, 64].includes(head.length) || base.length !== head.length ||
        !GIT_OBJECT_ID_PATTERN.test(head) || !GIT_OBJECT_ID_PATTERN.test(base)) {
      throw new GitServiceError("invalid_git_input", "Expected two full Git commit ids");
    }
    if (base === head) return true;
    const args = ["--no-replace-objects", "merge-base", "--is-ancestor", base, head];
    const result = await this.executeReadGit(workspace, args);
    if (result.exitCode === 0 || result.exitCode === 1) return result.exitCode === 0;
    throw createGitCommandFailedError(args, result.exitCode, getCommandErrorText(result));
  }

  async getStatus(input: GitReadStatusInput): Promise<GitStatusResult> {
    const runId = readRunId(input.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspaceRoot);
    // Mirror the exact paths checked by staged selection, including both sides of a move.
    const statusArgs = input.liveReview
      ? [...GIT_STATUS_PORCELAIN_V2_ARGS, "--no-renames"]
      : GIT_STATUS_PORCELAIN_V2_ARGS;
    const args = input.path === undefined ? statusArgs
      : ["--literal-pathspecs", ...statusArgs, "--", validateRepoRelativePath(input.path)];
    const result = await this.executor.execute({
      runId,
      cwd: workspaceRoot,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });

    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }

    return parsePorcelainV2Status(result.stdout);
  }

  resolveBranchReviewBase(workspace: GitReadFilesystemContext, head: string | null, comparisonRef?: string) {
    return resolveReviewBase((args) => this.executeReadGit(workspace, args), head, comparisonRef);
  }

  listBranchReviewRefs(workspace: GitReadFilesystemContext) {
    return listReviewRefs((args) => this.executeReadGit(workspace, args));
  }

  getBranchReviewFiles(workspace: GitReadFilesystemContext, baseCommit: string) {
    return readBranchReviewFiles((args) => this.executeReadGit(workspace, [...args]), baseCommit);
  }

  async getDiff(input: GitDiffInput): Promise<GitDiffResult> {
    const runId = readRunId(input.workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
    const paths =
      input.paths.length > 0 ? validateExplicitRepoPaths(input.paths) : [];
    const args: string[] = [
      ...LIVE_DIFF_ARGS,
      "--find-renames",
      ...(input.context === "compact"
        ? ["--unified=3", "--inter-hunk-context=0"]
        : ["--unified=999999"]),
    ];
    if (input.baseCommit) {
      if (input.staged || !GIT_OBJECT_ID_PATTERN.test(input.baseCommit)) {
        throw new GitServiceError("malformed_status_output", "Invalid comparison commit");
      }
      args.push("--no-renames", input.baseCommit);
    } else if (input.staged) {
      args.push("--cached");
    }
    if (paths.length > 0) {
      args.push("--", ...paths);
    }
    const result = await this.executor.execute({
      literalPathspecs: true,
      preserveBlankContext: true,
      runId,
      cwd: workspaceRoot,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });

    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }

    return {
      files: [],
      patch: result.stdout,
    };
  }

  async getFileLineCounts(
    input: GitFileLineCountsInput,
  ): Promise<readonly GitFileLineCount[]> {
    const runId = readRunId(input.workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
    const paths = validateExplicitRepoPaths(input.paths);
    const counts = new Map<string, Omit<GitFileLineCount, "path">>();
    const diffArgs = input.liveReview ? [...LIVE_DIFF_ARGS, "--no-renames"] : LIVE_DIFF_ARGS;
    await this.mergeNumstat(workspaceRoot, runId, counts, [
      ...diffArgs,
      "--numstat",
    ]);
    await this.mergeNumstat(workspaceRoot, runId, counts, [
      ...diffArgs,
      "--cached",
      "--numstat",
    ]);
    for (const path of paths) {
      if (counts.has(path)) {
        continue;
      }
      const stat = await this.readUntrackedDiff(input.workspace, path, "--numstat");
      const lineCount = stat === null ? null : readFirstNumstatAddition(stat);
      if (lineCount !== null) {
        counts.set(path, { additions: lineCount, deletions: 0 });
      }
    }
    return paths.flatMap((path) => {
      const count = counts.get(path);
      return count ? [{ path, ...count }] : [];
    });
  }

  async getUntrackedFileDiff(
    input: GitUntrackedFileInput,
  ): Promise<GitUntrackedFileDiffResult | null> {
    const path = validateRepoRelativePath(input.path);
    // Live review needs text patches and binary summaries, never encoded file bodies.
    const patch = await this.readUntrackedDiff(input.workspace, path, "--patch");
    return patch === null ? null : { path, patch };
  }

  async getRepoIdentity(input: GitRepoIdentityInput): Promise<string | null> {
    const remoteUrl = await this.readConfigValue({
      workspace: input.workspace,
      key: "remote.origin.url",
    });
    return remoteUrl ? normalizeRepoIdentity(remoteUrl) : null;
  }

  async probeRepository(
    input: GitRepositoryProbeInput,
  ): Promise<GitRepositoryProbeResult> {
    const workspaceRoot = validateWorkspaceRoot(input.workspaceRoot);
    const repositoryRootResult = await this.executor.execute({
      cwd: workspaceRoot,
      args: ["rev-parse", "--show-toplevel"],
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
      readOnlyProbe: true,
    });
    if (repositoryRootResult.exitCode !== 0) {
      throw createGitCommandFailedError(
        ["rev-parse", "--show-toplevel"],
        repositoryRootResult.exitCode,
        getCommandErrorText(repositoryRootResult),
      );
    }

    const statusResult = await this.executor.execute({
      cwd: workspaceRoot,
      args: GIT_STATUS_PORCELAIN_V2_ARGS,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
      readOnlyProbe: true,
    });
    if (statusResult.exitCode !== 0) {
      throw createGitCommandFailedError(
        GIT_STATUS_PORCELAIN_V2_ARGS,
        statusResult.exitCode,
        getCommandErrorText(statusResult),
      );
    }

    const configResult = await this.executor.execute({
      cwd: workspaceRoot,
      args: ["config", "--null", "--get-regexp", "^remote\\.origin\\.url$"],
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
      readOnlyProbe: true,
    });
    const remoteUrl =
      configResult.exitCode === 0
        ? parseNullDelimitedConfig(configResult.stdout).get("remote.origin.url")
        : null;
    return {
      repositoryRoot: repositoryRootResult.stdout.trim(),
      repositoryIdentity: remoteUrl ? normalizeRepoIdentity(remoteUrl) : null,
      githubRepository: remoteUrl && configResult.stdout.split("\0").filter(Boolean).length === 1
        ? githubRepositoryFromOrigin(remoteUrl) : null,
      branch: parsePorcelainV2Status(statusResult.stdout).branch.head,
      isDirty: parsePorcelainV2Status(statusResult.stdout).isDirty,
    };
  }

  async readConfigValue(input: GitConfigValueInput): Promise<string | null> {
    const values = await this.readConfigValues(input.workspace);
    const value = values.get(input.key);
    return value && value.length > 0 ? value : null;
  }

  async capturePatch(
    input: GitCapturePatchInput,
  ): Promise<GitPatchCaptureResult> {
    const trackedPatch = await this.captureTrackedPatch(input);
    const untrackedPatch = await this.captureUntrackedPatch(input);
    const baseCommitSha = await this.readOptionalGitValue(input.workspace, [
      "rev-parse",
      "HEAD",
    ]);
    const branch = await this.readOptionalGitValue(input.workspace, [
      "branch",
      "--show-current",
    ]);
    return {
      patch: [trackedPatch, untrackedPatch].filter(hasPatchContent).join("\n"),
      baseCommitSha,
      branch,
    };
  }

  async captureSnapshot(
    input: GitSnapshotInput,
  ): Promise<GitWorkspaceSnapshot> {
    return await captureGitWorkspaceSnapshot(this.executor, input);
  }

  async exportSnapshotPatch(
    input: GitSnapshotPatchInput,
  ): Promise<GitSnapshotPatchResult> {
    return await exportGitWorkspaceSnapshotPatch(this.executor, input);
  }

  async getSnapshotDiff(input: GitSnapshotDiffInput): Promise<GitDiffResult> {
    return await diffGitWorkspaceSnapshots(this.executor, input);
  }

  async stageFiles(input: GitStageInput): Promise<GitStatusResult> {
    return await this.mutateExplicitPaths(input, "add");
  }

  async unstageFiles(input: GitStageInput): Promise<GitStatusResult> {
    return await this.mutateExplicitPaths(input, "reset", "HEAD");
  }

  readStagedSelection(input: GitStageInput, expiresAt: number) {
    return readStagedSelection(this.executor, input, expiresAt);
  }

  async commit(input: GitCommitInput): Promise<GitCommitResult> {
    const runId = RunIdSchema.parse(input.workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
    const paths = validateExplicitRepoPaths(input.paths);
    const message = validateCommitMessage(input.message);
    if (input.expectedTerminalTreeId === undefined && (input.expectedBaselineTreeId !== undefined || input.expectedHeadSha !== undefined || input.expectedBranchRef !== undefined)) {
      throw new GitServiceError("invalid_git_input", "Artifact baseline guards require a terminal tree");
    }
    let expectedBranchRef: string | undefined;
    if (input.expectedBranchRef !== undefined) {
      if (!input.expectedBranchRef.startsWith("refs/heads/")) {
        throw new GitServiceError("invalid_git_input", "Artifact publication requires an explicit branch ref");
      }
      expectedBranchRef = `refs/heads/${validateBranchNamePolicy(input.expectedBranchRef.slice(11))}`;
    }
    if (this.executor.supportsArtifactIndexGuard !== true) {
      throw new GitServiceError("git_process_containment_unavailable", "Selected commits require a proven pre-HEAD index guard");
    }
    if (this.executor.supportsIndexTransactions !== true) {
      throw new GitServiceError("git_process_containment_unavailable", "Git executor does not advertise contained atomic index transactions");
    }
    const direct = input.expectedTerminalTreeId === undefined;
    if (direct !== (input.expectedSelection !== undefined)) {
      throw new GitServiceError("invalid_git_input", "Provide exactly one captured staged selection or immutable artifact");
    }
    const captured = input.expectedSelection;
    const expectedSelection = captured
      ? validateSelection({ runId, filesystemRoot: workspaceRoot }, paths, captured.status, captured.expiresAt)
      : undefined;
    if (direct && (!expectedSelection || !captured || captured.runId !== runId ||
        captured.filesystemRoot !== workspaceRoot || captured.head !== expectedSelection.head ||
        captured.branchName !== expectedSelection.branchName)) throw selectionConflict();
    const args = [
      "-c", `user.name=${input.author.name}`,
      "-c", `user.email=${input.author.email}`,
      "--literal-pathspecs", "commit",
      // Native artifact publication validates its legacy wire envelope.
      ...(direct ? ["-m", message] : ["--only", "-m", message, "--", ...paths]),
    ];

    const parentCheckId = direct && input.confirmParentMismatch ? crypto.randomUUID() : undefined;
    const result = await this.executor.execute({
      runId,
      cwd: workspaceRoot,
      args,
      indexTransaction: {
        paths,
        ...(parentCheckId ? { parentCheckId } : {}),
        ...(expectedSelection ? { expectedSelection } : {}),
        ...(input.expectedTerminalTreeId !== undefined ? { expectedTerminalTreeId: validateGitObjectId(input.expectedTerminalTreeId) } : {}),
        ...(input.expectedBaselineTreeId !== undefined ? { expectedBaselineTreeId: validateGitObjectId(input.expectedBaselineTreeId) } : {}),
        ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: validateGitObjectId(input.expectedHeadSha) } : {}),
        ...(expectedBranchRef !== undefined ? { expectedBranchRef } : {}),
      },
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.indexPublication === "indeterminate") {
      throw new GitServiceError("git_commit_indeterminate", "Git commit outcome is uncertain. Inspect the branch, HEAD and staging before retrying. Do not retry automatically.", {
        ...(!direct ? { reason: result.stderr } : {}),
        exitCode: result.exitCode,
      });
    }
    if (result.exitCode === 126) {
      throw new GitServiceError("git_process_containment_unavailable", result.stderr);
    }
    if (result.lockedParentMismatch !== undefined) {
      if (parentCheckId && result.lockedParentMismatch === parentCheckId && result.exitCode === 1 &&
          !result.artifactConflict && !result.commitRefusal && !result.commitSha && !result.branchName)
        throw new GitServiceError("git_commit_parent_changed", "The reviewed parent changed before commit.");
      throw new GitServiceError("git_commit_indeterminate", "Git parent check could not be confirmed.");
    }
    if (result.artifactConflict) {
      if (direct) throw selectionConflict();
      throw new GitServiceError("git_artifact_conflict", "Selected files no longer match the immutable artifact or its baseline");
    }
    if (direct && result.exitCode !== 0 && result.commitRefusal === "hook") {
      throw new GitServiceError("git_commit_hook_rejected", COMMIT_HOOK_FAILURE, { exitCode: result.exitCode });
    }
    if (!direct && result.exitCode !== 0 && result.stderr === COMMIT_HOOK_FAILURE) {
      throw new GitServiceError("git_command_failed", COMMIT_HOOK_FAILURE, { exitCode: result.exitCode });
    }
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(args, result.exitCode, getCommandErrorText(result));
    }

    if (!result.commitSha || !result.branchName) {
      throw new GitServiceError("git_commit_indeterminate", "Git committed but result verification failed; do not retry automatically");
    }
    return { commitSha: result.commitSha, branchName: result.branchName, committedPaths: paths };
  }

  async push(input: GitPushInput): Promise<GitPushResult> {
    const runId = RunIdSchema.parse(input.workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
    const branchName = validateBranchNamePolicy(input.workspace.workingBranch);
    const remoteName = validateRemoteName(input.remoteName);
    const args = [
      "push",
      "-u",
      remoteName,
      `HEAD:${branchName}`,
    ];
    const result = await this.executor.execute({
      runId,
      cwd: workspaceRoot,
      args,
      environment: validateGitAuthEnvironment(input.authEnvironment),
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }

    return {
      remoteName,
      branchName,
      headSha: await this.readRequiredGitValue(input.workspace, [
        "rev-parse",
        "HEAD",
      ]),
    };
  }

  async pull(input: GitPullInput): Promise<void> {
    const remoteName = validateRemoteName(input.remoteName);
    const args = [
      "pull",
      "--ff-only",
      remoteName,
    ];
    if (input.branchName && input.branchName.trim().length > 0) {
      args.push(validateBranchNamePolicy(input.branchName));
    }
    await this.executeRequired(
      input.workspace,
      args,
      validateGitAuthEnvironment(input.authEnvironment),
    );
  }

  async fetch(input: GitFetchInput): Promise<void> {
    await this.executeRequired(
      input.workspace,
      ["fetch", validateRemoteName(input.remoteName)],
      validateGitAuthEnvironment(input.authEnvironment),
    );
  }

  async createBranch(input: GitBranchInput): Promise<GitBranchResult> {
    const branchName = validateBranchNamePolicy(input.branchName);
    const args = ["checkout", "-b", branchName];
    if (input.startPoint) {
      if (!GIT_OBJECT_ID_PATTERN.test(input.startPoint)) {
        throw new GitServiceError(
          "invalid_git_input",
          "Git branch start point must be an immutable object id",
        );
      }
      args.push(input.startPoint);
    }
    await this.executeRequired(input.workspace, args);
    return {
      branchName,
      message: `Created and switched to branch: ${branchName}`,
    };
  }

  async switchBranch(input: GitBranchInput): Promise<GitBranchResult> {
    const branchName = validateBranchNamePolicy(input.branchName);
    const result = await this.executeGit(input.workspace, [
      "checkout",
      branchName,
    ]);
    if (result.exitCode === 0) {
      return { branchName, message: `Switched to branch: ${branchName}` };
    }
    if (BRANCH_PATHSPEC_MISSING_PATTERN.test(result.stderr)) {
      await this.executeRequired(input.workspace, [
        "checkout",
        "--track",
        `origin/${branchName}`,
      ]);
      return {
        branchName,
        message: `Switched to tracking branch: ${branchName}`,
      };
    }
    throw createGitCommandFailedError(
      ["checkout", branchName],
      result.exitCode,
      getCommandErrorText(result),
    );
  }

  async listBranches(input: GitBranchListInput): Promise<GitBranchListResult> {
    const result = await this.executeRequired(input.workspace, [
      "branch",
      "-a",
    ]);
    return {
      output: result.stdout || "No branches found",
    };
  }

  async validateBranch(
    input: GitBranchValidationInput,
  ): Promise<GitBranchValidationResult> {
    return validateBranchWithGit(this.executor, {
      runId: RunIdSchema.parse(input.runId),
      workspaceRoot: validateWorkspaceRoot(input.workspaceRoot),
      branchName: input.branchName,
    });
  }

  private async mutateExplicitPaths(
    input: GitStageInput,
    command: "add" | "reset",
    revision?: "HEAD",
  ): Promise<GitStatusResult> {
    const runId = RunIdSchema.parse(input.workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
    const paths = validateExplicitRepoPaths(input.paths);
    const args = ["--literal-pathspecs", command, ...(revision ? [revision] : []), "--", ...paths];
    const result = await this.executor.execute({
      runId,
      cwd: workspaceRoot,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }
    return await this.getStatus({
      runId,
      workspaceRoot,
    });
  }

  private async mergeNumstat(
    workspaceRoot: string,
    runId: string | undefined,
    counts: Map<string, Omit<GitFileLineCount, "path">>,
    args: readonly string[],
  ): Promise<void> {
    const result = await this.executor.execute({
      runId: readRunId(runId),
      cwd: workspaceRoot,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.exitCode === 0) {
      mergeNumstatIntoMap(result.stdout, counts);
    }
  }

  private async readUntrackedDiff(
    workspace: GitReadFilesystemContext,
    path: string,
    format: "--patch" | "--numstat",
  ): Promise<string | null> {
    const args = ["ls-files", "-z", "--others", "--exclude-standard", "--", path];
    const result = await this.executor.execute({
      runId: readRunId(workspace.runId),
      cwd: validateWorkspaceRoot(workspace.filesystemRoot),
      literalPathspecs: true,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(args, result.exitCode, getCommandErrorText(result));
    }
    if (result.stdout !== path + "\0") return null;

    // --no-index takes file operands, but a lone dash still denotes stdin.
    const file = path === "-" ? "./-" : path;
    const diffArgs = [...LIVE_DIFF_ARGS, format, "--no-index", "--", "/dev/null", file];
    const diff = await this.executeReadGit(workspace, diffArgs);
    if (diff.exitCode !== 0 && diff.exitCode !== 1) {
      throw createGitCommandFailedError(diffArgs, diff.exitCode, getCommandErrorText(diff));
    }
    return diff.stdout;
  }

  private async captureTrackedPatch(
    input: GitCapturePatchInput,
  ): Promise<string> {
    const baseline = input.baselineTree
      ? await this.createBaselineIndex(input)
      : null;
    const result = await this.executeRequired(
      input.workspace,
      [
        "diff",
        "--binary",
        "--no-ext-diff",
        "--find-renames",
        "--unified=999999",
        ...(baseline ? [] : ["HEAD"]),
        ...toPathspecArgs(input.paths),
      ],
      baseline?.environment,
    );
    return result.stdout;
  }

  private async createBaselineIndex(input: GitCapturePatchInput): Promise<{
    readonly path: string;
    readonly environment: Readonly<Record<string, string>>;
  }> {
    const baselineTree = validateGitObjectId(input.baselineTree ?? "");
    const path = `/tmp/legioncode-baseline-${crypto.randomUUID()}.index`;
    const environment = { GIT_INDEX_FILE: path };
    await this.executeRequired(
      input.workspace,
      ["read-tree", baselineTree],
      environment,
    );
    return { path, environment };
  }

  private async captureUntrackedPatch(
    input: GitCapturePatchInput,
  ): Promise<string> {
    const baselinePaths = input.baselineTree
      ? await this.listBaselinePaths(input)
      : new Set<string>();
    const includedPaths = input.paths?.length
      ? new Set(validateExplicitRepoPaths(input.paths))
      : null;
    const paths = (await this.listUntrackedPaths(input)).filter((path) => {
      if (includedPaths && !includedPaths.has(path)) return false;
      return !baselinePaths.has(path);
    });
    const patches: string[] = [];
    for (const path of paths) {
      const result = await this.executeGit(input.workspace, [
        "diff",
        "--binary",
        "--no-index",
        "--",
        "/dev/null",
        path,
      ]);
      if (result.exitCode !== 0 && result.exitCode !== 1) {
        throw createGitCommandFailedError(
          ["diff", "--binary", "--no-index", "--", "/dev/null", path],
          result.exitCode,
          getCommandErrorText(result),
        );
      }
      if (hasPatchContent(result.stdout)) {
        patches.push(result.stdout);
      }
    }
    return patches.join("\n");
  }

  private async listBaselinePaths(
    input: GitCapturePatchInput,
  ): Promise<ReadonlySet<string>> {
    const baselineTree = validateGitObjectId(input.baselineTree ?? "");
    const result = await this.executeRequired(input.workspace, [
      "ls-tree",
      "-r",
      "--name-only",
      baselineTree,
      ...toPathspecArgs(input.paths),
    ]);
    return new Set(result.stdout.split(/\r?\n/u).filter(Boolean));
  }

  private async listUntrackedPaths(
    input: GitCapturePatchInput,
  ): Promise<readonly string[]> {
    const result = await this.executeRequired(input.workspace, [
      "ls-files",
      "-z",
      "--others",
      "--exclude-standard",
    ]);
    return result.stdout
      .split("\0")
      .filter((path) => shouldKeepPatchPath(path, input.internalPathPrefix));
  }

  private async executeRequired(
    workspace: GitFilesystemContext,
    args: readonly string[],
    environment?: Readonly<Record<string, string>>,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const result = await this.executeGit(workspace, args, environment);
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }
    return result;
  }

  private async executeGit(
    workspace: GitFilesystemContext,
    args: readonly string[],
    environment?: Readonly<Record<string, string>>,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    // Preserve the required identity boundary for all existing scoped operations.
    return this.executeReadGit({
      ...workspace, runId: RunIdSchema.parse(workspace.runId),
    }, args, environment);
  }

  private async executeReadGit(
    workspace: GitReadFilesystemContext,
    args: readonly string[],
    environment?: Readonly<Record<string, string>>,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return await this.executor.execute({
      runId: readRunId(workspace.runId),
      cwd: validateWorkspaceRoot(workspace.filesystemRoot),
      args,
      environment,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
  }

  private async readConfigValues(
    workspace: GitCommitInput["workspace"],
  ): Promise<ReadonlyMap<string, string>> {
    const result = await this.executeGit(workspace, [
      "config",
      "--null",
      "--list",
    ]);
    if (result.exitCode !== 0) {
      return new Map();
    }
    return parseNullDelimitedConfig(result.stdout);
  }

  private async readRequiredGitValue(
    workspace: GitCommitInput["workspace"],
    args: readonly string[],
  ): Promise<string> {
    const runId = RunIdSchema.parse(workspace.runId);
    const workspaceRoot = validateWorkspaceRoot(workspace.filesystemRoot);
    const result = await this.executor.execute({
      runId,
      cwd: workspaceRoot,
      args,
      timeoutMs: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw createGitCommandFailedError(
        args,
        result.exitCode,
        getCommandErrorText(result),
      );
    }
    return result.stdout.trim();
  }

  private async readOptionalGitValue(
    workspace: GitCommitInput["workspace"],
    args: readonly string[],
  ): Promise<string | null> {
    const result = await this.executeGit(workspace, args);
    if (result.exitCode !== 0) {
      return null;
    }
    const value = result.stdout.trim();
    return value.length > 0 ? value : null;
  }
}

function parseNullDelimitedConfig(stdout: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const entry of stdout.split("\0")) {
    if (entry.length === 0) {
      continue;
    }
    const separatorIndex = entry.indexOf("\n");
    if (separatorIndex < 0) {
      continue;
    }
    values.set(entry.slice(0, separatorIndex), entry.slice(separatorIndex + 1));
  }
  return values;
}

function getCommandErrorText(result: {
  readonly stdout: string;
  readonly stderr: string;
}): string {
  return result.stderr.trim().length > 0 ? result.stderr : result.stdout;
}

function validateCommitMessage(message: string): string {
  const normalized = message.trim();
  if (normalized.length === 0 || GIT_COMMIT_MESSAGE_PATTERN.test(message)) {
    throw new GitServiceError(
      "invalid_git_input",
      "Commit message is required and cannot contain newlines",
    );
  }
  return normalized;
}

function mergeNumstatIntoMap(
  stdout: string,
  counts: Map<string, Omit<GitFileLineCount, "path">>,
): void {
  for (const line of stdout.split("\n")) {
    const entry = parseNumstatLine(line);
    if (!entry) {
      continue;
    }
    const existing = counts.get(entry.path);
    counts.set(entry.path, {
      additions: (existing?.additions ?? 0) + entry.additions,
      deletions: (existing?.deletions ?? 0) + entry.deletions,
    });
  }
}

function parseNumstatLine(
  line: string,
): { path: string; additions: number; deletions: number } | null {
  const [rawAdditions, rawDeletions, ...pathParts] = line.trim().split("\t");
  const path = pathParts.join("\t");
  const additions = Number.parseInt(rawAdditions ?? "", 10);
  const deletions = Number.parseInt(rawDeletions ?? "", 10);
  if (!path || Number.isNaN(additions) || Number.isNaN(deletions)) {
    return null;
  }
  return { path, additions, deletions };
}

function readFirstNumstatAddition(stdout: string): number | null {
  const firstEntry = stdout
    .split("\n")
    .map((line) => parseNumstatLine(line))
    .find((entry) => entry !== null);
  return firstEntry?.additions ?? null;
}

function shouldKeepPatchPath(
  path: string,
  internalPathPrefix: string | undefined,
): boolean {
  if (path.length === 0) {
    return false;
  }
  if (!internalPathPrefix) {
    return true;
  }
  return (
    path !== internalPathPrefix && !path.startsWith(`${internalPathPrefix}/`)
  );
}

function toPathspecArgs(
  paths: readonly string[] | undefined,
): readonly string[] {
  if (!paths || paths.length === 0) {
    return [];
  }
  return ["--", ...validateExplicitRepoPaths(paths)];
}

function validateGitObjectId(value: string): string {
  if (!GIT_OBJECT_ID_PATTERN.test(value)) {
    throw new GitServiceError("invalid_git_input", "Invalid Git object id");
  }
  return value;
}

function hasPatchContent(patch: string): boolean {
  return /\S/u.test(patch);
}

// The normalized identity below discards the scheme. Validate the original
// transport first, rejecting file URLs, credentials, query strings and aliases.
function githubRepositoryFromOrigin(remoteUrl: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)\/?$/i.exec(remoteUrl);
  if (!match?.[1]) return null;
  const repository = match[1].replace(/\.git$/i, "");
  const parsed = LocalWorkspaceGrantSchema.shape.githubRepository.safeParse(repository);
  return parsed.success ? parsed.data ?? null : null;
}

function normalizeRepoIdentity(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const sshMatch = trimmed.match(/^git@([^:]+):(.+)$/);
  if (sshMatch?.[1] && sshMatch[2]) {
    const normalizedPath = normalizeRepoIdentityPath(sshMatch[2]);
    return normalizedPath
      ? `${sshMatch[1].toLowerCase()}/${normalizedPath}`
      : null;
  }
  try {
    const parsed = new URL(trimmed);
    const normalizedPath = normalizeRepoIdentityPath(parsed.pathname);
    return normalizedPath
      ? `${parsed.host.toLowerCase()}/${normalizedPath}`
      : null;
  } catch {
    return null;
  }
}

function normalizeRepoIdentityPath(pathname: string): string | null {
  const normalized = pathname
    .replace(/^\/+/u, "")
    .replace(/\.git$/iu, "")
    .replace(/\/+$/u, "")
    .toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function validateGitAuthEnvironment(
  environment: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!environment || Object.keys(environment).length === 0) {
    return undefined;
  }
  const keys = Object.keys(environment).sort();
  if (
    keys.join(",") !==
      "GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0" ||
    environment.GIT_CONFIG_COUNT !== "1" ||
    environment.GIT_CONFIG_KEY_0?.toLowerCase() !== "http.extraheader" ||
    !environment.GIT_CONFIG_VALUE_0?.toLowerCase().startsWith(
      "authorization: basic ",
    )
  ) {
    throw new GitServiceError(
      "invalid_git_input",
      "Git auth environment must be the canonical HTTP extraheader config",
    );
  }
  return environment;
}

/** Only explicit read contexts may omit Run correlation. */
function readRunId(runId: string | undefined) {
  return runId === undefined ? undefined : RunIdSchema.parse(runId);
}
