import type { AppServerEnvironmentSnapshot, LocalTurnConfigurationOptions, LocalWorkspaceGrant } from "@repo/platform-protocol";

/** Presentation of server capabilities; admission and grants remain server-owned. */
export function desktopWorkspaceAvailability(
  environment: AppServerEnvironmentSnapshot | null,
  workspace: LocalWorkspaceGrant | null,
  sdkReady: boolean,
  configuration?: LocalTurnConfigurationOptions | null,
) {
  const ready = sdkReady && environment?.kind === "local" && environment.status === "ready" &&
    workspace?.readiness === "ready";
  const hasGit = Boolean(ready && workspace.capabilities.includes("git"));
  const supports = (capability: string) => Boolean(ready && environment.capabilities.includes(capability));
  const folderPlan = Boolean(ready && workspace.repositoryIdentity === null &&
    workspace.capabilities.length === 1 && workspace.capabilities[0] === "filesystem" &&
    supports("turn-execution-v1") && supports("folder-plan-v1") &&
    configuration?.modes.includes("plan"));
  return {
    folderPlan,
    threadInputs: hasGit && supports("thread-input-v1"),
    files: Boolean(ready && workspace.capabilities.includes("filesystem") && supports("workspace-files-v1")),
    gitReads: hasGit && supports("workspace-git-reads-v1"),
    worktrees: hasGit && supports("workspace-local-worktrees-v1"),
    review: hasGit && supports("artifact-review-v1"),
    commit: hasGit && supports("artifact-commit-v1"),
    execution: folderPlan || (hasGit && supports("turn-execution-v1"))
      ? { available: true as const }
      : { available: false as const, reason: ready && !hasGit
          ? workspace.reason ?? "Native tasks are unavailable for this folder."
          : "Local execution is unavailable in this environment." },
  };
}
