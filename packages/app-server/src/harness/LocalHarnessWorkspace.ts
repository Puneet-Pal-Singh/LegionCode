import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { MemoryWorkspaceManifestRepository, parseWorkspaceManifest } from "@repo/workspace-core";
import { createLocalArtifactCapture } from "../local-artifact-capture.js";
import { createCaptureGitService, type LocalCaptureGitOptions } from "../local-capture-git.js";
import { createLocalReadOnlyGitService } from "../local-readonly-git.js";
import type { LocalHarnessRuntimeBinding } from "./LocalTurnService.js";

export type HarnessGitOptions = Omit<LocalCaptureGitOptions, "metadataIdentity" | "inspectMetadataLayout">;

/** Borrow the admitted writer throughout capture. Only the Turn owner releases it. */
export async function prepareHarnessWorkspace(
  { admission, physical: { root, writer }, signal }: Parameters<LocalHarnessRuntimeBinding["prepare"]>[0],
  git: HarnessGitOptions,
  storageDirectory: string,
) {
  const { run, turn, runAttemptId } = admission;
  const { filesystemRoot, workspace } = root;
  signal.throwIfAborted();
  await root.assertReadCurrent();
  const probe = await root.inspectWorktree?.();
  if (!probe || !probe.branch || probe.branch !== workspace.branch ||
      probe.repositoryRoot !== filesystemRoot || probe.repositoryIdentity !== workspace.repositoryIdentity) {
    throw new Error("Local harness requires the granted repository and branch");
  }
  signal.throwIfAborted();
  const reader = await createLocalReadOnlyGitService({
    ...git, purpose: "repo_probe", probeRoot: filesystemRoot,
    withRootAuthority: root.withRootAuthority, turnSignal: signal,
  });
  const head = await reader.readRepositoryHead({ workspaceRoot: filesystemRoot, runId: run.id });
  if (head.branchRef !== `refs/heads/${probe.branch}` ||
      probe.headSha !== (head.kind === "born" ? head.headSha : "(initial)")) {
    throw new Error("Local harness repository HEAD changed during preparation");
  }
  await root.assertReadCurrent();
  signal.throwIfAborted();

  const workspaceManifests = new MemoryWorkspaceManifestRepository();
  await workspaceManifests.create(parseWorkspaceManifest({
    runId: run.id, workspaceId: run.workspaceId, workerId: run.workerId,
    repoOwner: run.userId, repoName: basename(filesystemRoot), repoUrl: pathToFileURL(filesystemRoot).href,
    baseBranch: probe.branch, workingBranch: probe.branch, baseSha: head.headSha, headSha: head.headSha,
    executionLocation: "desktop_local", filesystemRoot,
    artifactNamespace: `${run.workspaceId}/${run.id}/${runAttemptId}`,
    permissionProfileId: run.permissionProfileId, state: probe.isDirty ? "dirty" : "ready",
    lastError: null, createdAt: run.createdAt, updatedAt: run.updatedAt,
  }));
  const gitSnapshots = createLocalArtifactCapture({
    binding: root, lease: writer, storageDirectory,
    scope: {
      userId: run.userId, workspaceId: run.workspaceId, threadId: run.threadId,
      runId: run.id, turnId: turn.id, runAttemptId,
    },
    git: createCaptureGitService(writer, {
      ...git, metadataIdentity: root.metadataIdentity, inspectMetadataLayout: root.inspectMetadataLayout,
    }, signal),
  });
  return { workspaceManifests, gitSnapshots };
}
