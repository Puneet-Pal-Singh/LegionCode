import type { LocalPersistence } from "@repo/event-store/local";
import type { ArtifactId, TurnId } from "@repo/platform-protocol";
import { executeSingleProcessMac } from "@legioncode/execution-engine/runtime/desktop/SingleExecutableProcess";
import type { LocalTurnArtifactReads } from "./local-turn-artifact-reads.js";
import type { LocalWorkspaceService } from "./local-workspace.js";
import { trustedLocalGitContext } from "./local-git-context.js";

export type LocalReviewedCommitExport = (
  request: { turnId: TurnId; artifactId: ArtifactId; commitSha: string },
  signal: AbortSignal,
) => Promise<{ commitSha: string; parentSha: string; pack: Uint8Array }>;

/** Read bytes for a previously reviewed commit without borrowing a writer or network authority. */
export function createLocalReviewedCommitExport(options: {
  persistence: Pick<LocalPersistence, "turnArtifacts">;
  workspaces: Pick<LocalWorkspaceService, "bindForExecution" | "getAuthorized">;
  reads: Pick<LocalTurnArtifactReads, "getTurnDiffArtifact">;
  gitExecutable: string;
  processHelperPath: string;
  protectedCredentialDirectory: string;
}): LocalReviewedCommitExport {
  return async (request, signal) => {
    signal.throwIfAborted();
    const source = await options.reads.getTurnDiffArtifact({ turnId: request.turnId });
    if (!source || source.artifactId !== request.artifactId)
      throw new Error("The saved review no longer matches the reviewed commit");
    const { run, turn, runAttemptId } = source.admission;
    const receipt = await options.persistence.turnArtifacts.forAttempt({
      userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
      runId: run.id, turnId: turn.id, runAttemptId,
    }).getReviewedCommit({ artifactId: request.artifactId, commitSha: request.commitSha });
    const parentSha = receipt?.parentSha;
    if (!receipt || !parentSha) throw new Error("A closed reviewed commit with a verified parent is required");

    const gitContext = trustedLocalGitContext();
    signal.throwIfAborted();
    const binding = await options.workspaces.bindForExecution(run.workspaceId);
    const readSignal = AbortSignal.any([signal, binding.signal, AbortSignal.timeout(30_000)]);
    const check = () => {
      readSignal.throwIfAborted();
      binding.assertCurrent();
    };
    const matchesReceipt = (grant: typeof binding.workspace | null) => grant?.readiness === "ready" &&
      grant.workspaceId === run.workspaceId && grant.repositoryIdentity === receipt.repositoryIdentity &&
      grant.grantedAt === receipt.grantedAt;
    let pack: Uint8Array;
    try {
      const observeExecution = binding.observeNativeExecution;
      check();
      if (!observeExecution || !matchesReceipt(binding.workspace))
        throw new Error("The original reviewed-commit workspace grant is unavailable");
      const inspect = async () => {
        const layout = await binding.inspectMetadataLayout({
          signal: readSignal, purpose: "mutation", observeExecution,
        });
        check();
        const storage = layout.storage;
        if (layout.identity !== binding.metadataIdentity ||
            storage?.alternates !== "absent_or_empty" || storage.grafts !== "absent_or_empty")
          throw new Error("The original Git object storage is unavailable");
        return { ...layout, storage };
      };
      const original = await inspect();
      const exported = await binding.withRootAuthority(binding.filesystemRoot, async (authority) => {
        const operation = executeSingleProcessMac({
          executable: options.gitExecutable,
          args: [],
          cwd: binding.filesystemRoot,
          cwdFd: authority.cwdFd,
          sandbox: { ...authority.sandbox, protectedCredentialDirectory: options.protectedCredentialDirectory },
          signal: authority.signal,
          processHelperPath: options.processHelperPath,
          trustedGitContext: gitContext,
          readOnlyProbe: true,
          exactGitStdout: true,
          environment: { GIT_OPTIONAL_LOCKS: "0" },
          reviewedGitPack: {
            gitDirectory: original.gitDirectory, commitSha: receipt.commitSha, parentSha,
          },
        });
        const result = await operation.result.catch((error) => {
          if (!operation.quiescent) throw error;
          return null;
        });
        if (!operation.quiescent || result?.outputClosed)
          throw new Error("The Git pack process did not confirm closure");
        const bytes = result?.exitCode === 0 && !result.signal && !result.timedOut && !result.truncated
          ? operation.exactStdout : undefined;
        return { bytes, quiescent: true, outputClosed: false };
      }, readSignal);
      const after = await inspect();
      if (original.gitDirectory !== after.gitDirectory || original.commonDirectory !== after.commonDirectory ||
          original.backlinkPath !== after.backlinkPath || original.storage.identity !== after.storage.identity)
        throw new Error("Git object storage changed during reviewed commit export");
      check();
      if (!exported.bytes || exported.bytes.byteLength < 32 ||
          !Buffer.from(exported.bytes.subarray(0, 4)).equals(Buffer.from("PACK")))
        throw new Error("Git could not return a complete bounded pack for the reviewed commit");
      pack = exported.bytes;
    } finally {
      await binding.close();
    }
    readSignal.throwIfAborted();
    const grant = await options.workspaces.getAuthorized(run.workspaceId);
    readSignal.throwIfAborted();
    if (!matchesReceipt(grant)) throw new Error("The reviewed-commit workspace grant changed");
    return { commitSha: receipt.commitSha, parentSha, pack };
  };
}
