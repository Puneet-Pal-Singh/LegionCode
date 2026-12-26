import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { LocalGitHubPublishPlanSchema, type LocalGitHubPublishPlan } from "./local-github-publish-operation";
import type { ReviewedCommitExportRequest } from "./local-reviewed-commit-export";
import type { DesktopLocalPublicationScope } from "../shared/local-publication";

const operationIdSchema = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const recordSchema = z.object({ version: z.literal(1), plan: LocalGitHubPublishPlanSchema }).strict();
const receiptSchema = z.object({ version: z.literal(1), number: z.number().int().positive().safe() }).strict();
const publicationIndexSchema = z.object({
  version: z.literal(1), originKey: operationIdSchema, operationId: operationIdSchema,
}).strict();
const maxRecordBytes = 256 * 1024;

type PublicationIdentity = {
  repositoryId: number;
  baseBranch: string;
  commitSha: string;
};

export type LocalPublicationOrigin = Readonly<ReviewedCommitExportRequest & Pick<DesktopLocalPublicationScope, "target" | "accountId">>;

function publicationOriginKey(origin: LocalPublicationOrigin): string {
  return createHash("sha256")
    .update(JSON.stringify([origin.target, origin.accountId, origin.turnId, origin.artifactId, origin.commitSha]))
    .digest("hex");
}

export function localPublicationId(identity: PublicationIdentity): string {
  return createHash("sha256")
    .update(JSON.stringify([identity.repositoryId, identity.baseBranch, identity.commitSha]))
    .digest("hex");
}

export function localPublicationBranch(operationId: string): string {
  return `legioncode/${operationIdSchema.parse(operationId).slice(0, 32)}`;
}

function planId(plan: LocalGitHubPublishPlan): string {
  return localPublicationId({
    repositoryId: plan.target.repositoryId, baseBranch: plan.base.branch, commitSha: plan.commit.sha,
  });
}

async function readJournalFile(root: string, name: string): Promise<unknown> {
  const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  if (!file) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() ||
        (info.mode & 0o777) !== 0o600 || info.size > maxRecordBytes)
      throw new Error("The local publication record is invalid");
    const data = await file.readFile();
    if (data.length > maxRecordBytes) throw new Error("The local publication record is too large");
    return JSON.parse(data.toString("utf8"));
  } finally {
    await file.close();
  }
}

async function writeJournalFile(root: string, name: string, record: object): Promise<boolean> {
  const data = Buffer.from(JSON.stringify(record));
  if (data.length > maxRecordBytes) throw new Error("The local publication record is too large");
  const temporary = join(root, `pending-${randomUUID()}`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(temporary, join(root, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    const dir = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
    return true;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function readReviewIndex(root: string, originKey: string): Promise<string | null> {
  const record = await readJournalFile(root, `review-${originKey}.publication`);
  if (record === undefined) return null;
  const index = publicationIndexSchema.parse(record);
  if (index.originKey !== originKey) throw new Error("The publication record does not match the saved review");
  return index.operationId;
}

/** An approved intent survives app restarts and is reserved once before any remote mutation. */
export function createLocalPublicationJournal(userData: string) {
  const directory = async () => {
    const root = join(await realpath(userData), "local-github-publications-v1");
    await mkdir(root, { recursive: true, mode: 0o700 });
    const info = await lstat(root);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700 ||
        await realpath(root) !== root) throw new Error("The local publication journal is unavailable");
    return root;
  };

  return {
    async read(operationId: string): Promise<LocalGitHubPublishPlan | null> {
      const id = operationIdSchema.parse(operationId);
      const record = await readJournalFile(await directory(), id);
      if (record === undefined) return null;
      const { plan } = recordSchema.parse(record);
      if (planId(plan) !== id || plan.headBranch !== localPublicationBranch(id))
        throw new Error("The local publication record does not match its approved branch");
      return plan;
    },
    async reserve(plan: LocalGitHubPublishPlan): Promise<boolean> {
      const validated = LocalGitHubPublishPlanSchema.parse(plan);
      const id = planId(validated);
      if (validated.headBranch !== localPublicationBranch(id))
        throw new Error("The approved publication branch changed");
      return writeJournalFile(await directory(), id, { version: 1, plan: validated });
    },
    async readPublishedPullRequest(operationId: string): Promise<number | null> {
      const id = operationIdSchema.parse(operationId);
      const record = await readJournalFile(await directory(), `${id}.published`);
      return record === undefined ? null : receiptSchema.parse(record).number;
    },
    async recordPublishedPullRequest(operationId: string, number: number): Promise<void> {
      const id = operationIdSchema.parse(operationId);
      const root = await directory();
      const name = `${id}.published`;
      const receipt = receiptSchema.parse({ version: 1, number });
      if (await writeJournalFile(root, name, receipt)) return;
      if (receiptSchema.parse(await readJournalFile(root, name)).number !== receipt.number)
        throw new Error("The confirmed pull request does not match the saved publication");
    },
    async readPublicationForReview(origin: LocalPublicationOrigin): Promise<string | null> {
      return readReviewIndex(await directory(), publicationOriginKey(origin));
    },
    async recordPublicationForReview(origin: LocalPublicationOrigin, operationId: string): Promise<boolean> {
      const originKey = publicationOriginKey(origin);
      const index = publicationIndexSchema.parse({ version: 1, originKey, operationId });
      const root = await directory();
      if (await writeJournalFile(root, `review-${originKey}.publication`, index)) return true;
      return await readReviewIndex(root, originKey) === operationId;
    },
  };
}
