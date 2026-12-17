import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { LocalGitHubPublishPlanSchema, type LocalGitHubPublishPlan } from "./local-github-publish-operation";

const operationIdSchema = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const recordSchema = z.object({ version: z.literal(1), plan: LocalGitHubPublishPlanSchema }).strict();
const maxRecordBytes = 256 * 1024;

type PublicationIdentity = {
  repositoryId: number;
  baseBranch: string;
  commitSha: string;
};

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
      const root = await directory();
      const file = await open(join(root, id), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
      if (!file) return null;
      try {
        const info = await file.stat();
        if (!info.isFile() || info.uid !== process.getuid?.() ||
            (info.mode & 0o777) !== 0o600 || info.size > maxRecordBytes)
          throw new Error("The local publication record is invalid");
        const data = await file.readFile();
        if (data.length > maxRecordBytes) throw new Error("The local publication record is too large");
        const { plan } = recordSchema.parse(JSON.parse(data.toString("utf8")));
        if (planId(plan) !== id || plan.headBranch !== localPublicationBranch(id))
          throw new Error("The local publication record does not match its approved branch");
        return plan;
      } finally {
        await file.close();
      }
    },
    async reserve(plan: LocalGitHubPublishPlan): Promise<boolean> {
      const validated = LocalGitHubPublishPlanSchema.parse(plan);
      const id = planId(validated);
      if (validated.headBranch !== localPublicationBranch(id))
        throw new Error("The approved publication branch changed");
      const data = Buffer.from(JSON.stringify({ version: 1, plan: validated }));
      if (data.length > maxRecordBytes) throw new Error("The local publication record is too large");
      const root = await directory();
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
          await link(temporary, join(root, id));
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
    },
  };
}
