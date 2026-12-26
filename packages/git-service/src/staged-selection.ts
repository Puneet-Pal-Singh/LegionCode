import { RunIdSchema } from "@repo/platform-protocol";
import { GitServiceError } from "./errors.js";
import type { GitCommandExecutor } from "./executor.js";
import type { GitStageInput } from "./types.js";
import { validateExplicitRepoPaths, validateWorkspaceRoot } from "./validation.js";

// Raw records bind each path to HEAD and staged object IDs and modes.
export const STAGED_SELECTION_ARGS = [
  "--literal-pathspecs", "diff", "--cached", "--raw", "--no-abbrev",
  "--no-renames", "--no-ext-diff", "--no-textconv", "--ita-invisible-in-index",
  "--ignore-submodules=none", "-z", "--",
] as const;

export async function readStagedSelection(
  executor: GitCommandExecutor,
  input: GitStageInput,
): Promise<string> {
  const paths = validateExplicitRepoPaths(input.paths);
  const result = await executor.execute({
    runId: RunIdSchema.parse(input.workspace.runId),
    cwd: validateWorkspaceRoot(input.workspace.filesystemRoot),
    args: [...STAGED_SELECTION_ARGS, ...paths],
    readOnlyProbe: true,
  });
  const records = result.stdout.split("\0");
  const selected = new Set(paths);
  if (
    result.exitCode !== 0 || result.indexPublication || result.stderr ||
    records.pop() !== "" || records.length !== 2 * selected.size ||
    records.some((value, i) => i % 2 === 1 && !selected.delete(value))
  ) {
    throw new GitServiceError(
      "git_artifact_conflict",
      "Select explicit files with staged changes and review their staged diff before committing.",
    );
  }
  return result.stdout;
}
