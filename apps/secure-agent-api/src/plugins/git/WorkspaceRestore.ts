import { captureGitWorkspaceSnapshot } from "@repo/git-service";
import type { Sandbox } from "../../ports/Sandbox";
import { restoreIndex, RestoreIndexId, type OriginalRestore } from "../../schemas/original-restore";
import { restoreOriginalProgress, verifyRestoreBase } from "./OriginalRestore";
import { SandboxGitCommandExecutor } from "./SandboxGitCommandExecutor";

type Execute = (argv: string[], options: Parameters<Sandbox["execIfRunning"]>[1],
  stdin?: ReadableStream) => ReturnType<Sandbox["execIfRunning"]>;

// The caller exclusively owns the running reservation. A replay can only
// inspect it, even when a user has since returned the worktree to its base.
export async function restoreWorkspaceBuild(
  execute: Execute, runId: string, evidence: OriginalRestore, patch: string,
  confirm: () => Promise<void>, receiptIndex?: string,
) {
  const { snapshot, checkoutId, baseTreeSha } = evidence;
  const cwd = "/home/sandbox/checkouts/" + checkoutId;
  const workspace = { runId, filesystemRoot: cwd };
  const deny = async () => { throw new Error("Restore requires original custody"); };
  const git = new SandboxGitCommandExecutor({
    exec: deny, readFile: deny, writeFile: deny, destroy: deny, execIfRunning: execute,
  }, { runId, borrowedLease: true }, "git.restore_progress");
  const original = await git.restoreIndexIdentity(cwd);
  if (receiptIndex !== undefined) {
    const current = await captureGitWorkspaceSnapshot(git, { workspace, snapshotKey: "restore-" + checkoutId });
    const branch = await git.execute({ args: ["symbolic-ref", "HEAD"], cwd, readOnlyProbe: true });
    if (original !== receiptIndex || current.headSha !== snapshot.baseCommitSha ||
        current.treeId !== snapshot.terminalTreeSha || branch.exitCode !== 0 ||
        branch.stdout !== "refs/heads/task/" + checkoutId + "\n")
      throw new Error("Restored checkout changed");
  } else if (!patch) {
    await verifyRestoreBase(git, cwd, checkoutId, () => ({
      headSha: snapshot.baseCommitSha, treeId: baseTreeSha,
    }));
  } else {
    let scratch: string | undefined;
    await restoreOriginalProgress(git, workspace, {
      evidence,
      async reserveIndex() {
        const result = await execute(["/usr/bin/mktemp", restoreIndex("X".repeat(24))], { cwd, timeoutMs: 2000 });
        if (result.exitCode !== 0) throw new Error("Restore index unavailable");
        scratch = RestoreIndexId.parse(result.stdout.match(/^\.git\/index\.legioncode-restore-([a-zA-Z0-9]+)\n$/)?.[1]);
        return scratch;
      },
      async dispatch(phase, index) {
        if (index !== scratch || await git.restoreIndexIdentity(cwd) !== original)
          throw new Error("Restore index changed");
        await confirm();
        const result = await execute(["git", "-c", "core.fsmonitor=false", "apply",
          phase === "preview" ? "--cached" : "--index", "--whitespace=nowarn", "-"],
          { cwd, timeoutMs: 20_000, env: { GIT_INDEX_FILE: restoreIndex(index) } }, new Response(patch).body!);
        if (result.exitCode !== 0) throw new Error("Saved progress unconfirmed");
      },
    });
    if (!scratch || (await execute(["/usr/bin/unlink", restoreIndex(scratch)], { cwd, timeoutMs: 2000 })).exitCode !== 0)
      throw new Error("Restore index release unconfirmed");
  }
  if (await git.restoreIndexIdentity(cwd) !== original) throw new Error("Restore index changed");
  return original;
}
