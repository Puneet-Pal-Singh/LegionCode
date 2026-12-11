import {
  DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  type GitCommandExecutionResult,
} from "./executor.js";
import { GitServiceError } from "./errors.js";
import { validateBranchNamePolicy } from "./refs.js";
import { readGitRepositoryMetadataPaths } from "./repository-metadata.js";
import type {
  GitWorktreeEntry,
  GitWorktreeExecutionLoan,
  GitWorktreeExecutionOwner,
  GitWorktreeListInput,
} from "./types.js";

const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_WORKTREES = 256;
const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const fixedConfig = [
  "--no-replace-objects",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.untrackedCache=false",
] as const;
const inventoryArgs = ["worktree", "list", "--porcelain", "-z"] as const;

/** A read-only host loan accepts only the inventory and its exact discovery commands. */
export function isGitWorktreeInventoryCommand(args: readonly string[], workspaceRoot: string): boolean {
  const commands = [
    ["rev-parse", "--path-format=absolute", "--show-toplevel"],
    ["rev-parse", "--absolute-git-dir"],
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    ["rev-parse", "--path-format=absolute", "--resolve-git-dir", `${workspaceRoot}/.git`],
    inventoryArgs,
  ];
  return fixedConfig.every((argument, index) => args[index] === argument) && commands.some((candidate) =>
    args.length === fixedConfig.length + candidate.length &&
    candidate.every((argument, index) => args[fixedConfig.length + index] === argument));
}

export async function listGitWorktrees(
  owner: GitWorktreeExecutionOwner | undefined,
  input: GitWorktreeListInput,
): Promise<readonly GitWorktreeEntry[]> {
  const operation = Object.freeze({
    kind: "list" as const,
    workspaceRoot: absolutePath(input.workspaceRoot),
  });
  if (!owner)
    throw new GitServiceError(
      "git_process_containment_unavailable",
      "Worktree inventory requires the current read-only Git binding",
    );
  let consumed = false;
  return owner.withOperation(operation, async (loan) => {
    if (consumed) throw invalid("A worktree inventory loan cannot be replayed");
    consumed = true;
    const session = new WorktreeSession(loan);
    await session.metadata(operation.workspaceRoot);
    return inventory(session, operation.workspaceRoot);
  });
}

class WorktreeSession {
  private readonly deadline =
    performance.now() + DEFAULT_GIT_COMMAND_TIMEOUT_MS;
  constructor(private readonly loan: GitWorktreeExecutionLoan) {}

  async metadata(workspaceRoot: string) {
    await this.loan.assertCurrent();
    const paths = await readGitRepositoryMetadataPaths(
      {
        execute: (input) => this.run(input.cwd, input.args),
      },
      { workspaceRoot },
    );
    // Only the original held-root owner can verify the discovered Git paths.
    await this.loan.verifyRepositoryMetadata(paths);
    await this.loan.assertCurrent();
  }

  async run(
    cwd: string,
    args: readonly string[],
  ): Promise<GitCommandExecutionResult> {
    await this.loan.assertCurrent();
    const remaining = Math.ceil(this.deadline - performance.now());
    if (remaining < 1)
      throw invalid("Worktree operation deadline expired; no automatic retry");
    const result = await this.loan.executor.execute({
      cwd,
      args: Object.freeze([...fixedConfig, ...args]),
      timeoutMs: remaining,
      readOnlyProbe: true,
    });
    await this.loan.assertCurrent();
    if (
      !Number.isInteger(result.exitCode) ||
      result.exitCode !== 0 ||
      result.indexPublication !== undefined ||
      result.artifactConflict !== undefined ||
      result.commitSha !== undefined ||
      result.branchName !== undefined ||
      typeof result.stdout !== "string" ||
      typeof result.stderr !== "string" ||
      new TextEncoder().encode(result.stdout).byteLength +
        new TextEncoder().encode(result.stderr).byteLength >
        MAX_OUTPUT_BYTES ||
      result.stdout.includes("\ufffd") ||
      result.stderr !== ""
    )
      throw new GitServiceError("git_command_failed", "Git worktree command result is unavailable");
    return result;
  }
}

async function inventory(
  session: WorktreeSession,
  cwd: string,
): Promise<readonly GitWorktreeEntry[]> {
  const result = await session.run(cwd, inventoryArgs);
  return parseInventory(result.stdout);
}

/** NUL-delimited paths/reasons are never parsed as terminal lines or unquoted. */
function parseInventory(output: string): readonly GitWorktreeEntry[] {
  if (!output.endsWith("\0\0")) throw invalid("Incomplete worktree inventory");
  const entries: GitWorktreeEntry[] = [];
  const seenPaths = new Set<string>();
  let fields = new Map<string, string>();
  for (const item of output.slice(0, -1).split("\0")) {
    if (item !== "") {
      const delimiter = item.indexOf(" ");
      const key = delimiter < 0 ? item : item.slice(0, delimiter);
      const value = delimiter < 0 ? "" : item.slice(delimiter + 1);
      if (
        ![
          "worktree",
          "HEAD",
          "branch",
          "detached",
          "bare",
          "locked",
          "prunable",
        ].includes(key) ||
        fields.has(key) ||
        (fields.size === 0 && key !== "worktree") ||
        value.length > 4096 ||
        (["bare", "detached"].includes(key) && value !== "")
      )
        throw invalid("Unsupported worktree inventory record");
      fields.set(key, value);
      continue;
    }
    const path = absolutePath(fields.get("worktree") ?? "");
    const bare = fields.has("bare"),
      detached = fields.has("detached");
    const headSha = fields.get("HEAD") ?? null,
      branchRef = fields.get("branch") ?? null;
    if (
      seenPaths.has(path) ||
      entries.length >= MAX_WORKTREES ||
      (bare
        ? fields.has("HEAD") || detached || branchRef !== null
        : headSha === null ||
          !commitPattern.test(headSha) ||
          detached === (branchRef !== null)) ||
      (branchRef !== null &&
        (!branchRef.startsWith("refs/heads/") ||
          branch(branchRef.slice(11)) !== branchRef.slice(11)))
    )
      throw invalid("Inconsistent worktree inventory");
    seenPaths.add(path);
    entries.push(
      Object.freeze({
        path,
        headSha,
        branchRef,
        bare,
        detached,
        locked: fields.get("locked") ?? null,
        prunable: fields.get("prunable") ?? null,
      }),
    );
    fields = new Map();
  }
  if (fields.size || entries.length === 0)
    throw invalid("Incomplete worktree inventory");
  return Object.freeze(entries);
}

function absolutePath(value: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value === "/" ||
    new TextEncoder().encode(value).byteLength > 4096 ||
    Array.from(value).some((character) => {
      const point = character.codePointAt(0) ?? 0;
      return (
        point < 32 ||
        point === 127 ||
        point === 0xfffd ||
        character === "\\" ||
        (point >= 0xd800 && point <= 0xdfff)
      );
    }) ||
    value
      .slice(1)
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  )
    throw invalid("Worktree path must be canonical and absolute");
  return value;
}
function branch(value: string): string {
  if (typeof value !== "string" || value.length > 240)
    throw invalid("Worktree branch name is invalid");
  return validateBranchNamePolicy(value);
}
function invalid(message: string): GitServiceError {
  return new GitServiceError("invalid_git_input", message);
}
