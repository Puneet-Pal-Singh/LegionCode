import { captureGitWorkspaceSnapshot, type GitCommandExecutor } from "@repo/git-service";
import { restoreIndex, type OriginalRestore } from "../../schemas/original-restore";

export interface RestoreOperation {
  evidence: OriginalRestore;
  reserveIndex(): Promise<string>;
  dispatch(phase: "preview" | "apply", index: string): Promise<void>;
}

export async function restoreOriginalProgress(
  git: GitCommandExecutor,
  workspace: { runId: string; filesystemRoot: string },
  operation: RestoreOperation,
) {
  const { snapshot, baseTreeSha, checkoutId } = operation.evidence;
  const { baseCommitSha, terminalTreeSha } = snapshot;
  const cwd = workspace.filesystemRoot;
  const run = async (args: string[], isolated = false) => {
    const result = await git.execute({
      args, cwd, timeoutMs: 20_000, readOnlyProbe: true,
      environment: isolated ? { GIT_INDEX_FILE: restoreIndex(index) } : undefined,
    });
    if (result.exitCode !== 0 || result.indexPublication === "indeterminate")
      throw new Error("Original Git command unconfirmed");
    return result.stdout;
  };
  const pinnedIndex = async () => {
    if (await run(["rev-parse", "--show-toplevel"]) !== cwd + "\n" ||
        await run(["rev-parse", "--absolute-git-dir"]) !== cwd + "/.git\n" ||
        await run(["symbolic-ref", "HEAD"]) !== "refs/heads/task/" + checkoutId + "\n" ||
        await run(["rev-parse", "HEAD", "HEAD^{tree}"]) !== baseCommitSha + "\n" + baseTreeSha + "\n")
      throw new Error("Pinned checkout changed");
    const hash = await run(["hash-object", "--no-filters", ".git/index"]);
    if (!/^[a-f0-9]{40}\n$/.test(hash)) throw new Error("Original index unavailable");
    return hash;
  };
  const clean = async () => {
    const entries = await run(["ls-files", "-v", "-z"]);
    if (entries.split("\0").some(entry => entry && !entry.startsWith("H ")) ||
        await run(["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=all", "--ignore-submodules=none"]))
      throw new Error("Original checkout has unreviewed changes");
  };
  const original = await pinnedIndex();
  await clean();
  const index = await operation.reserveIndex();
  // Preview against the authorized tree. Neither phase opens the user's
  // index for writing, even when the patch adds or removes files.
  await run(["read-tree", baseTreeSha], true);
  await operation.dispatch("preview", index);
  if (await run(["write-tree"], true) !== terminalTreeSha + "\n")
    throw new Error("Saved progress preview mismatch");
  await run(["read-tree", baseTreeSha], true);
  await run(["update-index", "--refresh"], true);
  await clean();
  if (await pinnedIndex() !== original) throw new Error("Original index changed");
  await operation.dispatch("apply", index);
  const final = await captureGitWorkspaceSnapshot(git, { workspace, snapshotKey: "restore-" + index });
  if (final.headSha !== baseCommitSha || final.treeId !== terminalTreeSha || await pinnedIndex() !== original)
    throw new Error("Saved progress could not be confirmed");
  return { treeSha: final.treeId, headSha: final.headSha };
}
