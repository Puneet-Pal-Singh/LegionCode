import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { LocalWorkspaceGrantSchema, WorkspaceIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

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
