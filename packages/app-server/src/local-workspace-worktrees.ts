import type { LocalPersistence } from "@repo/event-store/local";
import type { GitWorktreeEntry } from "@repo/git-service";
import {
  LocalWorkspaceGrantUnavailableError,
  type LocalWorkspaceExecutionBinding,
  type LocalWorkspaceService,
} from "./local-workspace.js";
import type { LocalWorkspaceWorktreesResult } from "./protocol.js";

export type WorktreeGrantReads = Pick<LocalPersistence["workspaceGrants"], "list" | "listProjects" | "read">;
export type WorktreeInventoryOptions = {
  workspaces: Pick<LocalWorkspaceService, "bindForExecution">;
  grants: WorktreeGrantReads;
};

/** Match Git's private inventory against independent retained workspace grants. */
export async function readGrantedLinkedWorktrees(
  options: WorktreeInventoryOptions,
  source: LocalWorkspaceExecutionBinding,
  signal: AbortSignal,
  list: () => Promise<readonly GitWorktreeEntry[]>,
): Promise<{ result: LocalWorkspaceWorktreesResult; authorizeResult(): Promise<void> }> {
  const original = await inspectWorktreeLayout(source, signal);
  const inventory = await list();
  const registered = new Map(inventory.filter((entry) => !entry.bare && entry.prunable === null)
    .map((entry) => [entry.path, entry]));
  if (!registered.has(source.filesystemRoot)) throw new Error("Source checkout is no longer registered");
  const [projects, grants] = await Promise.all([options.grants.listProjects(), options.grants.list()]);
  const visible = new Set(projects.filter((project) => project.association === "known").map((project) => project.workspaceId));
  const worktrees: LocalWorkspaceWorktreesResult["worktrees"] = [];
  const receipts: { grant: Extract<(typeof grants)[number], { version: 2 }>; signal: AbortSignal }[] = [];
  for (const grant of grants) {
    signal.throwIfAborted();
    if (grant.version !== 2 || grant.grant.readiness !== "ready" ||
        grant.grant.workspaceId === source.workspace.workspaceId || !visible.has(grant.grant.workspaceId)) continue;
    const entry = registered.get(grant.path);
    if (!entry) continue;
    let candidate: LocalWorkspaceExecutionBinding;
    try {
      candidate = await options.workspaces.bindForExecution(grant.grant.workspaceId);
    } catch (error) {
      if (!(error instanceof LocalWorkspaceGrantUnavailableError)) throw error;
      continue;
    }
    try {
      if (candidate.filesystemRoot !== grant.path || candidate.metadataIdentity !== grant.gitMetadataIdentity ||
          candidate.workspace.grantedAt !== grant.grant.grantedAt) throw new Error("Worktree grant changed");
      const layout = await inspectWorktreeLayout(candidate, signal);
      const branch = entry.branchRef === null ? null : entry.branchRef.slice("refs/heads/".length);
      if (entry.locked !== null || layout.kind !== "linked" || layout.commonDirectory !== original.commonDirectory ||
          layout.backlinkPath !== `${grant.path}/.git` || candidate.workspace.branch !== branch) continue;
      receipts.push({ grant, signal: candidate.signal });
      worktrees.push({ workspaceId: candidate.workspace.workspaceId, displayName: candidate.workspace.displayName, branch });
    } finally {
      await candidate.close();
    }
  }
  const latest = await list();
  for (const { grant } of receipts) {
    const before = registered.get(grant.path);
    const after = latest.find(entry => entry.path === grant.path);
    if (!before || !after || after.bare || after.locked !== null || after.prunable !== null ||
        after.branchRef !== before.branchRef || after.headSha !== before.headSha)
      throw new Error("Linked worktree changed during inventory");
  }
  const current = await inspectWorktreeLayout(source, signal);
  if (current.commonDirectory !== original.commonDirectory || current.gitDirectory !== original.gitDirectory ||
      current.backlinkPath !== original.backlinkPath) throw new Error("Source Git metadata changed");
  return {
    result: { worktrees },
    async authorizeResult() {
      const currentProjects = await options.grants.listProjects();
      const currentIds = new Set(currentProjects.filter((project) => project.association === "known").map((project) => project.workspaceId));
      for (const receipt of receipts) {
        signal.throwIfAborted();
        const { workspaceId, grantedAt } = receipt.grant.grant;
        const retained = await options.grants.read(workspaceId);
        receipt.signal.throwIfAborted();
        if (!currentIds.has(workspaceId) || retained?.version !== 2 || retained.grant.readiness !== "ready" ||
            retained.grant.grantedAt !== grantedAt || retained.path !== receipt.grant.path ||
            retained.gitMetadataIdentity !== receipt.grant.gitMetadataIdentity) throw new Error("Worktree grant changed");
      }
      for (const receipt of receipts) receipt.signal.throwIfAborted();
    },
  };
}

export async function inspectWorktreeLayout(binding: LocalWorkspaceExecutionBinding, signal: AbortSignal) {
  binding.assertCurrent();
  if (!binding.observeNativeExecution) throw new Error("Pinned Git metadata inspection is unavailable");
  const layout = await binding.inspectMetadataLayout({
    signal: AbortSignal.any([signal, binding.signal]),
    observeExecution: binding.observeNativeExecution,
  });
  binding.assertCurrent();
  return layout;
}
