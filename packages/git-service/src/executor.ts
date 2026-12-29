import type { GitStagedSelection } from "./types.js";
import type { RunId } from "@repo/platform-protocol";

export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 30_000;

export interface GitCommandExecutionInput {
  readonly runId?: RunId;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly environment?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly readOnlyProbe?: true;
  /** Keep the subcommand first for read policies that supply literal mode themselves. */
  readonly literalPathspecs?: true;
  readonly preserveBlankContext?: true;
  readonly indexTransaction?: {
    readonly paths: readonly string[];
    readonly expectedSelection?: GitStagedSelection;
    readonly parentCheckId?: string;
    readonly expectedTerminalTreeId?: string;
    readonly expectedBaselineTreeId?: string;
    readonly expectedHeadSha?: string;
    readonly expectedBranchRef?: string;
  };
}

export interface GitCommandExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly indexPublication?: "indeterminate";
  /** Direct commit hook rejection with quiescence and unchanged HEAD and branch. */
  readonly commitRefusal?: "hook";
  /** Echoed only after the locked parent check, before invoking commit. */
  readonly lockedParentMismatch?: string;
  readonly artifactConflict?: true;
  readonly commitSha?: string;
  readonly branchName?: string;
}

export interface GitCommandExecutor {
  readonly supportsIndexTransactions?: true;
  /** Proven pre-HEAD immutable-index enforcement, separate from generic commits. */
  readonly supportsArtifactIndexGuard?: true;
  execute(input: GitCommandExecutionInput): Promise<GitCommandExecutionResult>;
}

export {
  gitIndexTransactionArgs,
  gitCommandRunnerArgs,
  gitRestoreIndexRunnerArgs,
  gitReviewedPackRunnerArgs,
  gitProtectedWorktreeSnapshotRunnerArgs,
  gitProtectedWorktreeDiffRunnerArgs,
  gitCommandRunnerEnvironment,
  gitIndexTransactionHostSource,
  parseGitIndexTransactionResult,
} from "./index-transaction.js";

export { gitCommandEnvironment } from "./host-git-process.js";
export {
  executeNativeIndexTransaction,
  type NativeGitIndexSession,
  type NativeGitRefEffect,
  type NativeGitTransactionPort,
} from "./native-index-transaction.js";

export { failedWorkspaceRunnerArgs } from "./failed-workspace.js";
