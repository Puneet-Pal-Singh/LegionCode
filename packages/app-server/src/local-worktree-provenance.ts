import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, join } from "node:path";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { inspectWorktreeLayout } from "./local-workspace-worktrees.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const identity = z.string().regex(/^\d+:\d+:\d+$/u);
export const DelegatedWorktreeSchema = z.object({
  version: z.literal(1),
  operationId: z.string().regex(/^[a-f0-9]{32}$/u),
  workspaceId: WorkspaceIdSchema,
  grantedAt: LocalWorkspaceGrantSchema.shape.grantedAt,
  grantGeneration: z.number().int().nonnegative(),
  repositoryDigest: digest,
  sourceMetadata: z.string().min(1).max(512),
  sourceBranch: LocalWorkspaceGrantSchema.shape.branch,
  baseCommitSha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u),
  branchName: z.string().min(1).max(240),
  targetDigest: digest,
  root: identity,
  gitDirectory: identity,
  commonDirectory: identity,
}).strict();

export type DelegatedWorktree = Readonly<z.infer<typeof DelegatedWorktreeSchema>>;

export function worktreeDigest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function worktreeIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
}

// Only the host writer namespace owns admission evidence. Never trust a file
// in the writable checkout, or publish a raw remote URL in the journal.
export async function publishDelegatedWorktree(directory: string, input: DelegatedWorktree) {
  const receipt = DelegatedWorktreeSchema.parse(input);
  const file = await open(join(directory, `delegate-${receipt.operationId}.json`), "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(receipt));
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Only called inside the pinned host namespace and the target's physical lease. */
export async function validateDelegatedWorktree(
  binding: LocalWorkspaceExecutionBinding,
  directory: string,
  expected?: DelegatedWorktree,
): Promise<DelegatedWorktree | undefined> {
  const operationId = /^legioncode-delegate-([a-f0-9]{32})$/u.exec(basename(binding.filesystemRoot))?.[1];
  if (!operationId) {
    if (expected || /^legioncode\/worktree-[a-f0-9]{32}$/u.test(binding.workspace.branch ?? ""))
      throw new Error("Delegated branch is outside its managed checkout");
    return undefined;
  }
  const file = await open(join(directory, `delegate-${operationId}.json`),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let receipt: DelegatedWorktree;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid?.() ||
        (stat.mode & 0o777) !== 0o600 || stat.size > 8192) throw new Error("Invalid delegation record");
    receipt = Object.freeze(DelegatedWorktreeSchema.parse(JSON.parse(await file.readFile("utf8"))));
  } finally {
    await file.close();
  }
  const { workspace } = binding;
  if ((expected && JSON.stringify(expected) !== JSON.stringify(receipt)) ||
      receipt.operationId !== operationId || receipt.branchName !== "legioncode/worktree-" + operationId ||
      workspace.branch !== receipt.branchName || !workspace.repositoryIdentity ||
      receipt.repositoryDigest !== worktreeDigest(workspace.repositoryIdentity) ||
      receipt.targetDigest !== worktreeDigest(binding.filesystemRoot) ||
      !binding.assertDelegationSource || !binding.inspectWorktree)
    throw new Error("Delegated worktree provenance changed");
  const layout = await inspectWorktreeLayout(binding, binding.signal);
  if (layout.kind !== "linked" || layout.backlinkPath !== join(binding.filesystemRoot, ".git") ||
      worktreeIdentity(await binding.rootDirectory.stat({ bigint: true })) !== receipt.root ||
      worktreeIdentity(await lstat(layout.gitDirectory, { bigint: true })) !== receipt.gitDirectory ||
      worktreeIdentity(await lstat(layout.commonDirectory, { bigint: true })) !== receipt.commonDirectory)
    throw new Error("Delegated checkout or Git store changed");
  await binding.assertDelegationSource(receipt);
  const current = await binding.inspectWorktree();
  if (current.headSha !== receipt.baseCommitSha || current.branch !== receipt.branchName)
    throw new Error("Delegated checkout moved from its pinned base");
  await binding.assertReadCurrent();
  return receipt;
}
