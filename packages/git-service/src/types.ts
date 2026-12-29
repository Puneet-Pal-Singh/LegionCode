import type { GitCommandExecutor } from "./executor.js";

export interface GitWorkspaceContext {
  readonly runId: string;
  readonly filesystemRoot: string;
  readonly workingBranch: string;
}

/** Observational Git reads may have no Run; a supplied ID is still validated. */
export interface GitReadFilesystemContext {
  readonly runId?: string;
  readonly filesystemRoot: string;
}

export interface GitReadStatusInput {
  readonly liveReview?: boolean;
  readonly runId?: string;
  readonly workspaceRoot: string;
  readonly path?: string;
}

export interface GitFilesystemContext {
  readonly runId: string;
  readonly filesystemRoot: string;
}

export interface GitStatusInput {
  readonly runId: string;
  readonly workspaceRoot: string;
}

/** Unborn zero IDs represent absent HEAD guards, never commits. */
export type GitRepositoryHead = {
  readonly objectFormat: "sha1" | "sha256";
  readonly branchRef: string;
  readonly headSha: string;
} & ({ readonly kind: "born" } | { readonly kind: "unborn" });

export interface GitDiffInput {
  /** Agent reads need small hunks. Review consumers retain full-file context. */
  readonly context?: "compact" | "full";
  readonly workspace: GitReadFilesystemContext;
  readonly paths: readonly string[];
  readonly staged: boolean;
  readonly baseCommit?: string;
}

export interface GitDiffFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: GitChangedFileStatus;
  readonly additions: number;
  readonly deletions: number;
}

export interface GitDiffResult {
  readonly files: readonly GitDiffFile[];
  readonly patch: string;
}

export interface GitFileLineCount {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface GitFileLineCountsInput {
  readonly liveReview?: boolean;
  readonly workspace: GitReadFilesystemContext;
  readonly paths: readonly string[];
}

export interface GitUntrackedFileInput {
  readonly workspace: GitReadFilesystemContext;
  readonly path: string;
}

export interface GitUntrackedFileDiffResult {
  readonly path: string;
  readonly patch: string;
}

export interface GitRepoIdentityInput {
  readonly workspace: GitFilesystemContext;
}

export interface GitRepositoryProbeInput {
  readonly workspaceRoot: string;
}

export interface GitWorktreeListInput {
  readonly workspaceRoot: string;
}

export interface GitWorktreeCreateInput extends GitWorktreeListInput {
  readonly destinationRoot: string;
  readonly detached?: boolean;
  /** Full existing commit object ID, never a ref or commit-ish expression. */
  readonly baseCommitSha: string;
  readonly branchName: string;
}

export interface GitWorktreeRemoveInput extends GitWorktreeListInput {
  readonly targetRoot: string;
  readonly expectedHeadSha: string;
  readonly expectedBranchName: string;
}

/** Private Git inventory; these paths are neither grants nor UI projections. */
export interface GitWorktreeEntry {
  readonly path: string;
  readonly headSha: string | null;
  readonly branchRef: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  /** null means absent; empty string means present without a reason. */
  readonly locked: string | null;
  readonly prunable: string | null;
}

export type GitWorktreeOperation =
  | ({ readonly kind: "list" } & GitWorktreeListInput)
  | ({ readonly kind: "create" } & GitWorktreeCreateInput)
  | ({ readonly kind: "remove" } & GitWorktreeRemoveInput);

export interface GitWorktreeExecutionLoan {
  /** Actual qualified canonical Git transport; bound retained output to 1 MiB
   * while draining original channels. Overflow is never a closure receipt. */
  readonly executor: GitCommandExecutor;
  assertCurrent(): Promise<void>;
  /** Existing canonical metadata resolver plus actual held-FD graph/alias
   * verification, including the newly created destination when requested.
   * Paths alone or synthetic device/inode values are not authority. */
  verifyRepositoryMetadata(paths: GitRepositoryMetadataPaths): Promise<void>;
  /** Required on writer loans to fence uncertain Git or filesystem mutations. */
  retainUnknown?(): void;
}

/** Host-only dependency. Requests are intent, not authorization. Before consume,
 * the EXISTING workspace/writer owner verifies retained grants and management
 * intent, pins source/common metadata and destination authority, serializes
 * shared metadata, and rejects active targets. Create needs an authorized
 * disjoint managed parent/absent child; remove needs an exact managed target,
 * never an arbitrary selected user folder. No caller idle/managed flag suffices.
 *
 * Register originals before effects and hold this same loan through actual
 * subprocess/descendant, output and filesystem settlement, physical result
 * verification and durable publication. Callback resolution/Git exit is not
 * cleanup proof. Unknown remains fenced across restart with no automatic retry.
 * This extends the existing owner, not a synthetic Turn or second lease pool.
 */
export interface GitWorktreeExecutionOwner {
  withOperation<T>(
    operation: GitWorktreeOperation,
    consume: (loan: GitWorktreeExecutionLoan) => Promise<T>,
  ): Promise<T>;
}

export interface GitRepositoryProbeResult {
  readonly repositoryRoot: string;
  readonly repositoryIdentity: string | null;
  readonly githubRepository?: string | null;
  readonly branch: string | null;
  readonly isDirty: boolean;
}

export interface GitConfigValueInput {
  readonly workspace: GitFilesystemContext;
  readonly key: "user.name" | "user.email" | "remote.origin.url";
}

export interface GitCapturePatchInput {
  readonly workspace: GitFilesystemContext;
  readonly internalPathPrefix?: string;
  readonly baselineTree?: string;
  readonly paths?: readonly string[];
}

export interface GitPatchCaptureResult {
  readonly patch: string;
  readonly baseCommitSha: string | null;
  readonly branch: string | null;
}

export interface GitSnapshotInput {
  readonly workspace: GitFilesystemContext;
  readonly snapshotKey: string;
}

export interface GitSnapshotPatchInput {
  readonly workspace: GitFilesystemContext;
  readonly baseCommitSha: string;
  readonly terminalTreeSha: string;
}

export interface GitSnapshotPatchResult {
  readonly baseCommitSha: string;
  readonly terminalTreeSha: string;
  readonly patch: string;
}

export interface GitWorkspaceSnapshot {
  readonly runId: string;
  readonly filesystemRoot: string;
  readonly headSha: string;
  readonly treeId: string;
}

export interface GitSnapshotDiffInput {
  readonly workspace: GitFilesystemContext;
  readonly start: GitWorkspaceSnapshot;
  readonly terminal: GitWorkspaceSnapshot;
}

export interface GitStageInput {
  readonly workspace: GitFilesystemContext;
  readonly paths: readonly string[];
}

export interface GitCommitIdentity {
  readonly name: string;
  readonly email: string;
}

export interface GitStagedSelection extends GitFilesystemContext {
  /** Absolute owner deadline. Revalidation must never renew the selection. */
  readonly expiresAt: number;
  readonly status: string;
  readonly branchName: string;
  readonly head: string;
}

export interface GitCommitInput {
  /** Request positive evidence of a changed parent before direct publication. */
  readonly confirmParentMismatch?: true;
  /** Captured by the direct Git owner before resolving author identity. */
  readonly expectedSelection?: GitStagedSelection;
  /** Trusted immutable artifact guard, resolved by the host rather than the client. */
  readonly expectedTerminalTreeId?: string;
  readonly expectedBaselineTreeId?: string;
  readonly expectedHeadSha?: string;
  readonly expectedBranchRef?: string;
  readonly workspace: GitFilesystemContext;
  readonly paths: readonly string[];
  readonly message: string;
  readonly author: GitCommitIdentity;
}

export interface GitCommitResult {
  readonly commitSha: string;
  readonly branchName: string;
  readonly committedPaths: readonly string[];
}

export interface GitPushInput {
  readonly workspace: GitWorkspaceContext;
  readonly remoteName: string;
  readonly authEnvironment?: Readonly<Record<string, string>>;
}

export interface GitPushResult {
  readonly remoteName: string;
  readonly branchName: string;
  readonly headSha: string;
}

export interface GitPullInput {
  readonly workspace: GitFilesystemContext;
  readonly remoteName: string;
  readonly branchName?: string;
  readonly authEnvironment?: Readonly<Record<string, string>>;
}

export interface GitFetchInput {
  readonly workspace: GitFilesystemContext;
  readonly remoteName: string;
  readonly authEnvironment?: Readonly<Record<string, string>>;
}

export interface GitBranchInput {
  readonly workspace: GitFilesystemContext;
  readonly branchName: string;
  readonly startPoint?: string;
}

export interface GitBranchResult {
  readonly branchName: string;
  readonly message: string;
}

export interface GitBranchListInput {
  readonly workspace: GitFilesystemContext;
}

export interface GitBranchListResult {
  readonly output: string;
}

export interface GitBranchValidationInput {
  readonly runId: string;
  readonly workspaceRoot: string;
  readonly branchName: string;
}

export interface GitBranchValidationResult {
  readonly branchName: string;
  readonly checkedRef: string;
}

export type GitChangedFileStatus =
  | "added"
  | "copied"
  | "deleted"
  | "modified"
  | "renamed"
  | "type_changed"
  | "unmerged"
  | "untracked";

/** Resolution metadata only. A backend must verify held filesystem identities
 * and protect the full metadata/alias graph before treating it as authority. */
export interface GitRepositoryMetadataPaths {
  readonly version: 1;
  readonly workspaceRoot: string;
  readonly gitEntry: string;
  readonly gitDirectory: string;
  readonly commonDirectory: string;
  /** Linked checkout's .git target, matching the native layout contract. */
  readonly backlinkPath: string | null;
  /** Git-directory record whose association the physical owner must verify. */
  readonly backlinkRecordPath: string | null;
}

export interface GitService {
  getStatus(input: GitReadStatusInput): Promise<GitStatusResult>;
  getDiff(input: GitDiffInput): Promise<GitDiffResult>;
  getFileLineCounts(
    input: GitFileLineCountsInput,
  ): Promise<readonly GitFileLineCount[]>;
  getUntrackedFileDiff(
    input: GitUntrackedFileInput,
  ): Promise<GitUntrackedFileDiffResult | null>;
  getRepoIdentity(input: GitRepoIdentityInput): Promise<string | null>;
  probeRepository(input: GitRepositoryProbeInput): Promise<GitRepositoryProbeResult>;
  readConfigValue(input: GitConfigValueInput): Promise<string | null>;
  capturePatch(input: GitCapturePatchInput): Promise<GitPatchCaptureResult>;
  captureSnapshot(input: GitSnapshotInput): Promise<GitWorkspaceSnapshot>;
  exportSnapshotPatch(
    input: GitSnapshotPatchInput,
  ): Promise<GitSnapshotPatchResult>;
  getSnapshotDiff(input: GitSnapshotDiffInput): Promise<GitDiffResult>;
  stageFiles(input: GitStageInput): Promise<GitStatusResult>;
  unstageFiles(input: GitStageInput): Promise<GitStatusResult>;
  commit(input: GitCommitInput): Promise<GitCommitResult>;
  push(input: GitPushInput): Promise<GitPushResult>;
  pull(input: GitPullInput): Promise<void>;
  fetch(input: GitFetchInput): Promise<void>;
  createBranch(input: GitBranchInput): Promise<GitBranchResult>;
  switchBranch(input: GitBranchInput): Promise<GitBranchResult>;
  listBranches(input: GitBranchListInput): Promise<GitBranchListResult>;
  validateBranch(
    input: GitBranchValidationInput,
  ): Promise<GitBranchValidationResult>;
}

export type GitStatusCode = "." | "M" | "T" | "A" | "D" | "R" | "C" | "U";

export interface GitStatusXY {
  readonly index: GitStatusCode;
  readonly worktree: GitStatusCode;
}

export interface GitBranchStatus {
  readonly oid: string | null;
  readonly head: string | null;
  readonly upstream: string | null;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly detached: boolean;
}

export interface BaseGitStatusEntry {
  readonly path: string;
  readonly xy: GitStatusXY;
}

export interface OrdinaryGitStatusEntry extends BaseGitStatusEntry {
  readonly kind: "ordinary";
  readonly status: GitChangedFileStatus;
  readonly submodule: string;
  readonly headMode: string;
  readonly indexMode: string;
  readonly worktreeMode: string;
  readonly headObjectId: string;
  readonly indexObjectId: string;
}

export interface RenamedOrCopiedGitStatusEntry extends BaseGitStatusEntry {
  readonly kind: "renamed_or_copied";
  readonly status: "renamed" | "copied";
  readonly previousPath: string;
  readonly score: number;
  readonly submodule: string;
  readonly headMode: string;
  readonly indexMode: string;
  readonly worktreeMode: string;
  readonly headObjectId: string;
  readonly indexObjectId: string;
}

export interface UnmergedGitStatusEntry extends BaseGitStatusEntry {
  readonly kind: "unmerged";
  readonly status: "unmerged";
  readonly submodule: string;
  readonly stageOneMode: string;
  readonly stageTwoMode: string;
  readonly stageThreeMode: string;
  readonly worktreeMode: string;
  readonly stageOneObjectId: string;
  readonly stageTwoObjectId: string;
  readonly stageThreeObjectId: string;
}

export interface UntrackedGitStatusEntry {
  readonly kind: "untracked";
  readonly status: "untracked";
  readonly path: string;
}

export type GitStatusEntry =
  | OrdinaryGitStatusEntry
  | RenamedOrCopiedGitStatusEntry
  | UnmergedGitStatusEntry
  | UntrackedGitStatusEntry;

export interface GitStatusResult {
  readonly branch: GitBranchStatus;
  readonly entries: readonly GitStatusEntry[];
  readonly changedFileCount: number;
  readonly isDirty: boolean;
}
