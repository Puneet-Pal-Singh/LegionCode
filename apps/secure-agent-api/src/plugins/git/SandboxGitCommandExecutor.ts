import {
  gitCommandRunnerArgs,
  gitRestoreIndexRunnerArgs,
  gitCommandRunnerEnvironment,
  gitCommandEnvironment,
  parseGitIndexTransactionResult,
} from "@repo/git-service/executor";
import { GitServiceError } from "@repo/git-service/errors";
import type { Sandbox } from "../../ports/Sandbox";
import type {
  GitCommandExecutionInput,
  GitCommandExecutionResult,
  GitCommandExecutor,
} from "@repo/git-service";

import { runSafeCommand } from "../security/SafeCommand";
import type { ToolboxCommandContext } from "../security/ToolboxCommandContext";
import { withToolboxCommandContext } from "../security/ToolboxCommandContext";

export class SandboxGitCommandExecutor implements GitCommandExecutor {
  readonly supportsIndexTransactions = true as const;
  readonly supportsArtifactIndexGuard = true as const;
  constructor(
    private readonly sandbox: Sandbox,
    private readonly toolboxContext: ToolboxCommandContext,
    private readonly operation: string,
  ) {}

  async restoreIndexIdentity(cwd: string): Promise<string> {
    const result = await this.run({ cwd, args: [] }, true);
    if (result.exitCode !== 0 || result.indexPublication || result.stderr ||
        !/^\d+(?::\d+){5}$/u.test(result.stdout))
      throw new Error("Restore index identity unavailable");
    return result.stdout;
  }

  async execute(
    input: GitCommandExecutionInput,
  ): Promise<GitCommandExecutionResult> {
    try {
      gitCommandEnvironment({}, input.environment);
    } catch {
      throw new GitServiceError(
        "invalid_git_input",
        "Unsupported canonical Git environment override",
      );
    }
    return this.run(input, false);
  }

  private async run(input: GitCommandExecutionInput, inspectIndex: boolean): Promise<GitCommandExecutionResult> {
    try {
      const result = await runSafeCommand(
        this.sandbox,
        withToolboxCommandContext(
          {
            command: "node",
            args: inspectIndex ? gitRestoreIndexRunnerArgs(input.cwd) : gitCommandRunnerArgs(input),
            env: gitCommandRunnerEnvironment(input),
            cwd: input.cwd,
            runId: input.runId,
            timeoutMs: inspectIndex ? 2000 : 0,
            borrowedLease: true,
          },
          this.toolboxContext,
          this.operation,
        ),
        ["node"],
      );
      if (inspectIndex && (result.exitCode !== 0 || result.stderr || result.status !== "completed"))
        throw new Error("Restore index probe failed");
      const decoded = parseGitIndexTransactionResult(result.stdout);
      if (decoded.lockedParentMismatch && (result.exitCode !== 0 || result.status !== "completed" ||
          result.stderr || decoded.lockedParentMismatch !== input.indexTransaction?.parentCheckId))
        throw new Error("Unconfirmed Git parent check");
      if (decoded.exitCode === 126)
        throw new GitServiceError(
          "git_process_containment_unavailable",
          decoded.stderr,
        );
      return decoded;
    } catch (error) {
      if (inspectIndex)
        throw new GitServiceError("git_command_failed", "Restore requires a verified, unlocked Git index");
      if (error instanceof GitServiceError) throw error;
      throw new GitServiceError(
        "git_commit_indeterminate",
        "Git execution outcome is unavailable; do not retry automatically",
      );
    }
  }
}
