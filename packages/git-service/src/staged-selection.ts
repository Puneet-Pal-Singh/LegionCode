import { RunIdSchema } from "@repo/platform-protocol";
import { GitServiceError } from "./errors.js";
import type { GitCommandExecutor } from "./executor.js";
import { parsePorcelainV2Status } from "./status.js";
import type { GitFilesystemContext, GitStageInput, GitStagedSelection } from "./types.js";
import { validateExplicitRepoPaths, validateWorkspaceRoot } from "./validation.js";

// One observation binds the named HEAD, both object IDs, modes and XY state.
// Disable rename folding so both sides must be selected independently.
export const STAGED_SELECTION_ARGS = [
  "--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false",
  "status", "--porcelain=v2", "-z", "--branch", "--ahead-behind",
  "--no-renames", "--ignore-submodules=none", "--untracked-files=all",
  "--ignored=matching", "--",
] as const;

export function selectionConflict(): GitServiceError {
  return new GitServiceError(
    "git_artifact_conflict",
    "Check the branch and staged diff. Select exact, fully staged files with no unstaged edits and review again.",
  );
}

export function validateSelection(
  workspace: GitFilesystemContext,
  paths: readonly string[],
  status: string,
  expiresAt: number,
): GitStagedSelection {
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    throw new GitServiceError("git_artifact_conflict", "The staged selection expired. Review it again before committing.");
  }
  const selected = new Set(paths);
  if (selected.size !== paths.length || !status.endsWith("\0") || status.includes("\0! ") || status.includes("\uFFFD")) {
    throw selectionConflict();
  }
  const { branch, entries } = parsePorcelainV2Status(status);
  if (!branch.head || branch.detached || !branch.oid ||
      entries.length !== paths.length || entries.some(entry =>
        entry.kind !== "ordinary" || entry.submodule !== "N..." ||
        entry.xy.worktree !== "." || !["A", "D", "M", "T"].includes(entry.xy.index) ||
        !selected.delete(entry.path))) {
    throw selectionConflict();
  }
  return Object.freeze({
    runId: workspace.runId,
    filesystemRoot: workspace.filesystemRoot,
    expiresAt,
    status,
    branchName: branch.head,
    head: branch.oid === "(initial)" ? "unborn:refs/heads/" + branch.head : branch.oid,
  });
}

export async function readStagedSelection(
  executor: GitCommandExecutor,
  input: GitStageInput,
  expiresAt: number,
): Promise<GitStagedSelection> {
  const paths = validateExplicitRepoPaths(input.paths);
  const runId = RunIdSchema.parse(input.workspace.runId);
  const filesystemRoot = validateWorkspaceRoot(input.workspace.filesystemRoot);
  const result = await executor.execute({
    runId,
    cwd: filesystemRoot,
    args: [...STAGED_SELECTION_ARGS, ...paths],
    readOnlyProbe: true,
  });
  if (result.exitCode !== 0 || result.indexPublication || result.stderr) throw selectionConflict();
  return validateSelection({ runId, filesystemRoot }, paths, result.stdout, expiresAt);
}
