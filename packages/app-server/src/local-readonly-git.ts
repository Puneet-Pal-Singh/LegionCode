import { DefaultGitService, isGitWorktreeInventoryCommand, type GitWorktreeExecutionOwner } from "@repo/git-service";
import { createGitCommandFailedError, GitServiceError } from "@repo/git-service/errors";
import type { GitCommandExecutor } from "@repo/git-service/executor";
import {
  createVerifiedMacGitExecution,
  type VerifiedMacGitOptions,
} from "./local-mac-git-execution.js";
import { createNodeGitExecutor } from "./local-node-git-executor.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

/** Read-only Git algorithms through the existing held-root lender and guardian. */
export async function createLocalReadOnlyGitService(
  options: VerifiedMacGitOptions & {
    turnSignal?: AbortSignal;
    worktreeBinding?: LocalWorkspaceExecutionBinding;
  },
): Promise<Pick<DefaultGitService,
  "probeRepository" | "getStatus" | "readRepositoryHead" |
  "getDiff" | "getFileLineCounts" | "getUntrackedFileDiff" | "resolveBranchReviewBase" | "getBranchReviewFiles" | "listBranchReviewRefs" | "listWorktrees"
>> {
  const turnSignal = options.turnSignal;
  const macExecution = await createVerifiedMacGitExecution({
    ...options,
    purpose: "repo_probe",
    // The grant owner must check cancellation before lending its descriptor.
    // A cancelled operation that never dispatched cannot quarantine the root.
    withRootAuthority: (cwd, operation) =>
      options.withRootAuthority(cwd, operation, turnSignal),
  });
  const canonical = createNodeGitExecutor({ macExecution });
  const executor: GitCommandExecutor = {
    async execute(input) {
      if (
        input.indexTransaction !== undefined ||
        Object.keys(input.environment ?? {}).some(
          (key) => key.toUpperCase() === "GIT_INDEX_FILE",
        )
      ) {
        throw new GitServiceError(
          "git_process_containment_unavailable",
          "Read-only Git does not accept private index operations",
        );
      }
      const isDiff = input.args[0] === "diff";
      const pathspecAt = input.args.indexOf("--");
      const commandOptions = pathspecAt < 0 ? input.args : input.args.slice(0, pathspecAt);
      // Raw local review cannot invoke repository-configured diff helpers.
      // Insert fixed options before any caller-selected pathspec, including a
      // file whose literal name happens to match an option.
      const commandArgs = isDiff
        ? ["diff", "--no-ext-diff", "--no-textconv", ...input.args.slice(1)]
        : input.args;
      // Scope names are literal repository paths, never Git pathspec patterns.
      // Classify the original canonical command before adding this global flag.
      const args = isDiff || input.args[0] === "ls-files"
        ? ["--literal-pathspecs", ...commandArgs] : commandArgs;
      const result = await canonical.execute({ ...input, args, readOnlyProbe: true });
      const expectedDifference = isDiff && commandOptions.includes("--no-index") &&
        result.exitCode === 1 && result.stderr.length === 0;
      if ((isDiff || input.args[0] === "ls-files") && result.exitCode !== 0 && !expectedDifference) {
        // The hosted helpers tolerate missing counts/untracked data. A local
        // contained read failure must not become an empty successful review.
        // The expected no-index exit also requires clean stderr: the contained
        // executor reports truncated output as exit 1 plus a diagnostic.
        throw createGitCommandFailedError(args, result.exitCode, result.stderr || result.stdout);
      }
      return result;
    },
  };
  const git = new DefaultGitService(executor, options.worktreeBinding && turnSignal
    ? createWorktreeInventoryOwner(options.worktreeBinding, options.probeRoot, executor, turnSignal)
    : undefined);
  return {
    probeRepository: (input) => git.probeRepository(input),
    getStatus: (input) => git.getStatus(input),
    readRepositoryHead: (input) => git.readRepositoryHead(input),
    getDiff: (input) => git.getDiff(input),
    resolveBranchReviewBase: (workspace, head, comparisonRef) => git.resolveBranchReviewBase(workspace, head, comparisonRef),
    listBranchReviewRefs: (workspace) => git.listBranchReviewRefs(workspace),
    getBranchReviewFiles: (workspace, baseCommit) => git.getBranchReviewFiles(workspace, baseCommit),
    getFileLineCounts: (input) => git.getFileLineCounts(input),
    getUntrackedFileDiff: (input) => git.getUntrackedFileDiff(input),
    listWorktrees: (input) => git.listWorktrees(input),
  };
}

function createWorktreeInventoryOwner(
  binding: LocalWorkspaceExecutionBinding,
  workspaceRoot: string,
  executor: GitCommandExecutor,
  signal: AbortSignal,
): GitWorktreeExecutionOwner {
  const observeExecution = binding.observeNativeExecution;
  return {
    async withOperation(operation, consume) {
      if (operation.kind !== "list" || operation.workspaceRoot !== workspaceRoot ||
          binding.filesystemRoot !== workspaceRoot || !observeExecution) throw inventoryUnavailable();
      const assertCurrent = async () => {
        signal.throwIfAborted();
        binding.assertCurrent();
      };
      await assertCurrent();
      return consume({
        assertCurrent,
        executor: {
          async execute(input) {
            await assertCurrent();
            if (input.cwd !== workspaceRoot || input.readOnlyProbe !== true ||
                input.runId !== undefined || input.environment !== undefined || input.stdin !== undefined ||
                input.indexTransaction !== undefined || !isGitWorktreeInventoryCommand(input.args, workspaceRoot)) {
              throw inventoryUnavailable();
            }
            return executor.execute(input);
          },
        },
        async verifyRepositoryMetadata(paths) {
          await assertCurrent();
          const layout = await binding.inspectMetadataLayout({ signal, observeExecution });
          if (paths.workspaceRoot !== workspaceRoot || paths.gitDirectory !== layout.gitDirectory ||
              paths.commonDirectory !== layout.commonDirectory || paths.backlinkPath !== layout.backlinkPath)
            throw inventoryUnavailable();
          await assertCurrent();
        },
      });
    },
  };
}

function inventoryUnavailable(): GitServiceError {
  return new GitServiceError("git_process_containment_unavailable", "Linked worktree inventory requires the current read-only Git binding");
}
