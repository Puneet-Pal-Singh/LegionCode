import {
  DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  type GitCommandExecutionResult,
} from "./executor.js";
import { GitServiceError } from "./errors.js";
import { validateBranchNamePolicy } from "./refs.js";
import { readGitRepositoryMetadataPaths } from "./repository-metadata.js";
import type {
  GitWorktreeCreateInput,
  GitWorktreeEntry,
  GitWorktreeExecutionLoan,
  GitWorktreeExecutionOwner,
  GitWorktreeListInput,
  GitWorktreeOperation,
  GitWorktreeRemoveInput,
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
  return withOwner(owner, operation, async (session) => {
    await session.metadata(operation.workspaceRoot);
    return inventory(session, operation.workspaceRoot);
  });
}

export async function createGitWorktree(
  owner: GitWorktreeExecutionOwner | undefined,
  input: GitWorktreeCreateInput,
): Promise<GitWorktreeEntry> {
  // Snapshot every request field before the first await/owner callback.
  const operation = Object.freeze({
    kind: "create" as const,
    workspaceRoot: absolutePath(input.workspaceRoot),
    destinationRoot: absolutePath(input.destinationRoot),
    baseCommitSha: commit(input.baseCommitSha),
    branchName: branch(input.branchName),
    detached: input.detached === true,
    delegatedSourceBranch: input.delegatedSourceBranch == null
      ? input.delegatedSourceBranch : branch(input.delegatedSourceBranch),
  });
  disjoint(operation.workspaceRoot, operation.destinationRoot);
  return withOwner(owner, operation, async (session) => {
    const source = await session.metadata(operation.workspaceRoot);
    disjoint(source.commonDirectory, operation.destinationRoot);
    const before = await inventory(session, operation.workspaceRoot);
    if (
      !before.some(
        (entry) => entry.path === operation.workspaceRoot && !entry.bare,
      ) ||
      before.some((entry) => entry.path === operation.destinationRoot)
    )
      throw invalid(
        "Worktree destination is already registered or source is unsupported",
      );
    await supportedCheckout(
      session,
      operation.workspaceRoot,
      operation.baseCommitSha,
    );
    if (!operation.detached) {
      const checked = await session.run(operation.workspaceRoot, [
        "check-ref-format",
        "--branch",
        operation.branchName,
      ]);
      if (checked.stdout !== `${operation.branchName}\n`)
        throw invalid("Git rejected the exact branch name");
      const absent = await session.run(
        operation.workspaceRoot,
        ["show-ref", "--verify", "--quiet", `refs/heads/${operation.branchName}`],
        [0, 1],
      );
      if (absent.exitCode !== 1 || absent.stdout !== "")
        throw invalid("The new worktree branch already exists");
    }
    const verifyParent = async (entries: readonly GitWorktreeEntry[]) => {
      if (operation.delegatedSourceBranch === undefined) return;
      const parent = entries.find(entry => entry.path === operation.workspaceRoot);
      const expected = operation.delegatedSourceBranch === null
        ? null : `refs/heads/${operation.delegatedSourceBranch}`;
      if (operation.detached || !parent || parent.headSha !== operation.baseCommitSha ||
          parent.branchRef !== expected || parent.prunable !== null || parent.locked !== null)
        throw invalid("Delegated worktree source changed");
      // Ignored build products stay in the parent. Never copy, stash or reset.
      await cleanTarget(session, operation.workspaceRoot, false);
    };
    await verifyParent(before);
    // The owner has already pinned an absent managed destination and common
    // metadata authority. No raw executor or readOnlyProbe write exists here.
    await session.mutate(operation.workspaceRoot, [
      "worktree",
      "add",
      "--quiet",
      ...(operation.detached ? ["--detach"] : ["--no-track", "-b", operation.branchName]),
      "--",
      operation.destinationRoot,
      operation.baseCommitSha,
    ]);
    const after = await inventory(session, operation.workspaceRoot);
    const created = after.find(
      (entry) => entry.path === operation.destinationRoot,
    );
    if (
      !created ||
      created.bare ||
      created.detached !== operation.detached ||
      created.locked !== null ||
      created.prunable !== null ||
      created.headSha !== operation.baseCommitSha ||
      created.branchRef !== (operation.detached ? null : `refs/heads/${operation.branchName}`)
    )
      throw unknown(
        "Created worktree registration does not match its exact intent",
      );
    const target = await session.metadata(operation.destinationRoot);
    if (
      target.commonDirectory !== source.commonDirectory ||
      target.gitDirectory === target.commonDirectory ||
      target.backlinkPath !== target.gitEntry
    )
      throw unknown("Created worktree metadata association changed");
    await cleanTarget(session, operation.destinationRoot);
    if (operation.delegatedSourceBranch !== undefined) await verifyParent(after);
    return created;
  });
}

export async function removeGitWorktree(
  owner: GitWorktreeExecutionOwner | undefined,
  input: GitWorktreeRemoveInput,
): Promise<void> {
  const operation = Object.freeze({
    kind: "remove" as const,
    workspaceRoot: absolutePath(input.workspaceRoot),
    targetRoot: absolutePath(input.targetRoot),
    expectedHeadSha: commit(input.expectedHeadSha),
    expectedBranchName: branch(input.expectedBranchName),
  });
  disjoint(operation.workspaceRoot, operation.targetRoot);
  return withOwner(owner, operation, async (session) => {
    const source = await session.metadata(operation.workspaceRoot);
    const target = await session.metadata(operation.targetRoot);
    if (
      target.commonDirectory !== source.commonDirectory ||
      target.gitDirectory === target.commonDirectory ||
      target.backlinkPath !== target.gitEntry
    )
      throw invalid("Only the exact linked managed worktree may be removed");
    const before = await inventory(session, operation.workspaceRoot);
    const selected = before.find(
      (entry) => entry.path === operation.targetRoot,
    );
    if (
      !selected ||
      selected.bare ||
      selected.detached ||
      selected.locked !== null ||
      selected.prunable !== null ||
      selected.headSha !== operation.expectedHeadSha ||
      selected.branchRef !== `refs/heads/${operation.expectedBranchName}`
    )
      throw invalid("Managed worktree changed or is not removable");
    await supportedCheckout(
      session,
      operation.targetRoot,
      operation.expectedHeadSha,
    );
    await cleanTarget(session, operation.targetRoot);
    // No --force, recursive rm, branch deletion, reset, stash or prune. The
    // physical owner rejects active targets before lending this operation.
    await session.mutate(operation.workspaceRoot, [
      "worktree",
      "remove",
      "--",
      operation.targetRoot,
    ]);
    if (
      (await inventory(session, operation.workspaceRoot)).some(
        (entry) => entry.path === operation.targetRoot,
      )
    )
      throw unknown("Removed worktree registration remains present");
  });
}

class WorktreeSession {
  private readonly deadline =
    performance.now() + DEFAULT_GIT_COMMAND_TIMEOUT_MS;
  private dispatched = false;
  constructor(private readonly loan: GitWorktreeExecutionLoan) {}

  async metadata(workspaceRoot: string) {
    await this.loan.assertCurrent();
    const paths = await readGitRepositoryMetadataPaths(
      {
        execute: (input) => this.run(input.cwd, input.args),
      },
      { workspaceRoot },
    );
    // Reuse canonical Git discovery; only the existing held-FD owner can
    // validate root/common/backlink/aliases and pin a created destination.
    await this.loan.verifyRepositoryMetadata(paths);
    await this.loan.assertCurrent();
    return paths;
  }

  async run(
    cwd: string,
    args: readonly string[],
    allowed = [0],
    readOnly = true,
  ): Promise<GitCommandExecutionResult> {
    await this.loan.assertCurrent();
    const remaining = Math.ceil(this.deadline - performance.now());
    if (remaining < 1)
      throw invalid("Worktree operation deadline expired; no automatic retry");
    if (!readOnly) this.dispatched = true;
    const result = await this.loan.executor.execute({
      cwd,
      args: Object.freeze([...fixedConfig, ...args]),
      timeoutMs: remaining,
      ...(readOnly ? { readOnlyProbe: true as const } : {}),
    });
    await this.loan.assertCurrent();
    if (
      !Number.isInteger(result.exitCode) ||
      !allowed.includes(result.exitCode) ||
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
      throw unknown("Git worktree command result is unavailable");
    return result;
  }

  mutate(
    cwd: string,
    args: readonly string[],
  ): Promise<GitCommandExecutionResult> {
    return this.run(cwd, args, [0], false);
  }

  retainIfDispatched(): void {
    if (this.dispatched) this.loan.retainUnknown?.();
  }
}

async function withOwner<T>(
  owner: GitWorktreeExecutionOwner | undefined,
  operation: GitWorktreeOperation,
  consume: (session: WorktreeSession) => Promise<T>,
): Promise<T> {
  if (!owner)
    throw new GitServiceError(
      "git_process_containment_unavailable",
      "Managed worktrees require the existing host operation/writer owner",
    );
  let consumed = false;
  let session: WorktreeSession | undefined;
  try {
    return await owner.withOperation(operation, async (loan) => {
      if (consumed)
        throw invalid("A worktree operation loan cannot be replayed");
      consumed = true;
      if (operation.kind !== "list" && typeof loan.retainUnknown !== "function")
        throw invalid("A read-only loan cannot authorize worktree changes");
      session = new WorktreeSession(loan);
      return consume(session);
    });
  } catch (error) {
    // The FIRST loan stays retained across owner settlement/publication too.
    // A rejected replay cannot replace it, clear it or create another writer.
    session?.retainIfDispatched();
    throw error;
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

async function supportedCheckout(
  session: WorktreeSession,
  cwd: string,
  sha: string,
): Promise<void> {
  // No missing-object network, filter process or incomplete submodule setup is
  // admitted. Inspect configuration BEFORE looking up any object, since a
  // partial clone can otherwise lazy-fetch during the exact-commit check.
  const config = await session.run(
    cwd,
    [
      "config",
      "--null",
      "--get-regexp",
      "^(filter\\.|remote\\..*\\.promisor$|extensions\\.partialclone$|core\\.sparsecheckout$)",
    ],
    [0, 1],
  );
  if (config.exitCode !== 1 || config.stdout !== "")
    throw invalid(
      "Worktree filters, sparse and partial clones are unsupported",
    );
  const resolved = await session.run(cwd, [
    "rev-parse",
    "--verify",
    `${sha}^{commit}`,
  ]);
  if (resolved.stdout !== `${sha}\n`)
    throw invalid("The exact commit does not exist");
  const tree = await session.run(cwd, ["ls-tree", "-r", "-z", sha]);
  if (tree.stdout !== "" && !tree.stdout.endsWith("\0"))
    throw invalid("Incomplete commit tree inventory");
  for (const entry of tree.stdout.split("\0").filter(Boolean)) {
    if (
      !/^(?:100644|100755|120000) blob [a-f0-9]{40}(?:[a-f0-9]{24})?\t/u.test(
        entry,
      )
    )
      throw invalid(
        "Submodules or unsupported tree entries prevent worktree management",
      );
  }
}

async function cleanTarget(
  session: WorktreeSession,
  cwd: string,
  includeIgnored = true,
): Promise<void> {
  const status = await session.run(cwd, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  const ignored = includeIgnored && await session.run(cwd, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "-z",
  ]);
  if (status.stdout !== "" || (ignored && ignored.stdout !== ""))
    throw invalid(
      "Managed worktree contains retained changes or ignored/untracked files",
    );
  const tracked = await session.run(cwd, ["ls-files", "-v", "-z"]);
  // Assume-unchanged and skip-worktree can hide modified tracked content from
  // ordinary status. Refuse those index flags rather than altering the index.
  if (
    (tracked.stdout !== "" && !tracked.stdout.endsWith("\0")) ||
    tracked.stdout
      .split("\0")
      .filter(Boolean)
      .some((entry) => !entry.startsWith("H "))
  )
    throw invalid("Managed worktree contains unsupported hidden index state");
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
function disjoint(left: string, right: string): void {
  if (
    left === right ||
    left.startsWith(`${right}/`) ||
    right.startsWith(`${left}/`)
  )
    throw invalid("Managed worktree destination overlaps source or metadata");
}
function branch(value: string): string {
  if (typeof value !== "string" || value.length > 240)
    throw invalid("Worktree branch name is invalid");
  return validateBranchNamePolicy(value);
}
function commit(value: string): string {
  if (
    typeof value !== "string" ||
    !commitPattern.test(value) ||
    /^0+$/u.test(value)
  )
    throw invalid("Worktrees require an exact nonzero commit object ID");
  return value;
}
function invalid(message: string): GitServiceError {
  return new GitServiceError("invalid_git_input", message);
}
function unknown(message: string): GitServiceError {
  return new GitServiceError("git_command_failed", message, {
    outcome: "unknown",
    automaticRetry: false,
  });
}
