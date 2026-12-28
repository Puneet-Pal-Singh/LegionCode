import { captureGitWorkspaceSnapshot, type GitCommandExecutor, type GitSnapshotInput } from "@repo/git-service";
import type { SandboxGitCommandExecutor } from "./SandboxGitCommandExecutor";
import { restoreIndex, type OriginalRestore } from "../../schemas/original-restore";

export interface RestoreOperation {
  evidence: OriginalRestore;
  reserveIndex(): Promise<string>;
  dispatch(phase: "preview" | "apply", index: string): Promise<void>;
}

async function runProbe(
  git: GitCommandExecutor,
  cwd: string,
  args: string[],
  environment?: { GIT_INDEX_FILE: string },
) {
  const result = await git.execute({
    args, cwd, timeoutMs: 20_000, readOnlyProbe: true,
    environment,
  });
  if (result.exitCode !== 0 || result.indexPublication === "indeterminate")
    throw new Error("Original Git command unconfirmed");
  return result.stdout;
}

type Probe = (args: string[]) => Promise<string>;

async function assertPinnedCheckout(
  run: Probe,
  cwd: string,
  checkoutId: string,
  baseCommitSha: string,
  baseTreeSha: string,
) {
  if (await run(["rev-parse", "--show-toplevel"]) !== cwd + "\n" ||
      await run(["rev-parse", "--absolute-git-dir"]) !== cwd + "/.git\n" ||
      await run(["symbolic-ref", "HEAD"]) !== "refs/heads/task/" + checkoutId + "\n" ||
      await run(["rev-parse", "HEAD", "HEAD^{tree}"]) !== baseCommitSha + "\n" + baseTreeSha + "\n")
    throw new Error("Pinned checkout changed");
}

async function assertCleanCheckout(run: Probe) {
  const entries = await run(["ls-files", "-v", "-z"]);
  if (entries.split("\0").some(entry => entry && !entry.startsWith("H ")) ||
      await run(["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=all", "--ignore-submodules=none"]))
    throw new Error("Original checkout has unreviewed changes");
}

// A worktree snapshot uses a disposable index. Its tree alone cannot
// establish that the checkout's real index is safe for restoration.
export async function captureRestoreBase(
  git: SandboxGitCommandExecutor,
  input: GitSnapshotInput,
  checkoutId: string,
) {
  return verifyRestoreBase(git, input.workspace.filesystemRoot, checkoutId,
    () => captureGitWorkspaceSnapshot(git, input));
}

export async function verifyRestoreBase<T extends { headSha: string; treeId: string }>(
  git: SandboxGitCommandExecutor,
  cwd: string,
  checkoutId: string,
  expected: () => Promise<T> | T,
) {
  if (cwd !== "/home/sandbox/checkouts/" + checkoutId)
    throw new Error("Restore checkout scope mismatch");
  const original = await git.restoreIndexIdentity(cwd);
  const snapshot = await expected();
  const run: Probe = args => runProbe(git, cwd, args);
  await assertPinnedCheckout(run, cwd, checkoutId, snapshot.headSha, snapshot.treeId);
  await assertCleanCheckout(run);
  if (await git.restoreIndexIdentity(cwd) !== original)
    throw new Error("Restore index changed during preflight");
  return snapshot;
}

export async function restoreOriginalProgress(
  git: GitCommandExecutor,
  workspace: { runId: string; filesystemRoot: string },
  operation: RestoreOperation,
) {
  const { snapshot, baseTreeSha, checkoutId } = operation.evidence;
  const { baseCommitSha, terminalTreeSha } = snapshot;
  const cwd = workspace.filesystemRoot;
  const run: Probe = args => runProbe(git, cwd, args);
  const pinnedIndex = async () => {
    await assertPinnedCheckout(run, cwd, checkoutId, baseCommitSha, baseTreeSha);
    const hash = await run(["hash-object", "--no-filters", ".git/index"]);
    if (!/^[a-f0-9]{40}\n$/.test(hash)) throw new Error("Original index unavailable");
    return hash;
  };
  const original = await pinnedIndex();
  await assertCleanCheckout(run);
  const index = await operation.reserveIndex();
  const isolated: Probe = args => runProbe(git, cwd, args, { GIT_INDEX_FILE: restoreIndex(index) });
  // Preview against the authorized tree. Neither phase opens the user's
  // index for writing, even when the patch adds or removes files.
  await isolated(["read-tree", baseTreeSha]);
  await operation.dispatch("preview", index);
  if (await isolated(["write-tree"]) !== terminalTreeSha + "\n")
    throw new Error("Saved progress preview mismatch");
  await isolated(["read-tree", baseTreeSha]);
  await isolated(["update-index", "--refresh"]);
  await assertCleanCheckout(run);
  if (await pinnedIndex() !== original) throw new Error("Original index changed");
  await operation.dispatch("apply", index);
  const final = await captureGitWorkspaceSnapshot(git, { workspace, snapshotKey: "restore-" + index });
  if (final.headSha !== baseCommitSha || final.treeId !== terminalTreeSha || await pinnedIndex() !== original)
    throw new Error("Saved progress could not be confirmed");
  return { treeSha: final.treeId, headSha: final.headSha };
}
