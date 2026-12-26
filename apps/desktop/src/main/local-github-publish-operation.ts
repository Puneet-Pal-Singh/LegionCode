import { z } from "zod";

export const MAX_LOCAL_REVIEWED_COMMIT_PACK_BYTES = 8 * 1024 * 1024;

const numericId = z.number().int().positive().safe();
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const targetSchema = z.object({
  accountId: numericId,
  repositoryId: numericId,
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u),
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u)
    .refine((name) => name !== "." && name !== ".."),
}).strict();

const planShape = z.object({
  target: targetSchema,
  base: z.object({ branch: z.string().max(240).refine(isGitBranch), sha: objectId }).strict(),
  headBranch: z.string().regex(/^legioncode\/[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/u),
  commit: z.object({ sha: objectId, parentSha: objectId }).strict(),
  pullRequest: z.object({
    title: z.string().min(1).max(256).regex(/^[^\0\r\n]+$/u).refine((title) => title.trim().length > 0),
    body: z.string().max(32_768).refine((body) => !body.includes("\0")),
  }).strict(),
}).strict();
const matchesApprovedBase = (plan: z.infer<typeof planShape>) =>
  plan.commit.parentSha === plan.base.sha &&
  plan.commit.sha.length === plan.base.sha.length &&
  plan.commit.sha !== plan.commit.parentSha &&
  plan.headBranch !== plan.base.branch;
export const LocalGitHubPublishPlanSchema = planShape.refine(matchesApprovedBase);
const requestSchema = planShape.extend({
  operationId: z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u),
  pack: z.instanceof(Uint8Array).refine(isBoundedGitPack),
}).refine(matchesApprovedBase)
  .refine(({ operationId, headBranch }) => headBranch === `legioncode/${operationId.slice(0, 32)}`);

export type LocalGitHubPublishTarget = Readonly<z.infer<typeof targetSchema>>;
export type LocalGitHubPublishPlan = Readonly<z.infer<typeof LocalGitHubPublishPlanSchema>>;
export type LocalGitHubPublishRequest = Readonly<z.infer<typeof requestSchema>>;

export type LocalGitHubRepository = LocalGitHubPublishTarget & { readonly writable: boolean };
export type LocalGitHubPullRequest = {
  readonly number: number;
  readonly htmlUrl: string;
  readonly state: "open" | "closed";
  readonly draft: boolean;
  readonly title: string;
  readonly body: string;
  readonly base: { readonly repositoryId: number | null; readonly branch: string; readonly sha: string };
  readonly head: { readonly repositoryId: number | null; readonly branch: string; readonly sha: string };
};

export interface LocalGitHubPublishScratch {
  /** Fetch from the approved repository only and return the observed base commit. */
  fetchBase(base: Readonly<LocalGitHubPublishPlan["base"]>): Promise<string>;
  /** Import the pack and read the requested commit's actual SHA and parent list. */
  materializeCommit(input: { pack: Uint8Array; commitSha: string }): Promise<{
    readonly sha: string;
    readonly parentShas: readonly string[];
  }>;
  /** Compare-create the exact ref from the materialized SHA, expecting no remote ref. */
  compareCreatePush(input: { headBranch: string; commitSha: string }): Promise<void>;
}

/** Writes are exposed only within the trusted installation credential borrow. */
export interface LocalGitHubPublication {
  withScratch(operation: (scratch: LocalGitHubPublishScratch) => Promise<void>): Promise<void>;
  createDraftPullRequest(input: {
    headBranch: string;
    baseBranch: string;
    title: string;
    body: string;
  }): Promise<number>;
}

/** Private Main dependencies. No renderer-supplied ports. */
export interface LocalGitHubPublishHost {
  readRepository(target: LocalGitHubPublishTarget, signal: AbortSignal): Promise<LocalGitHubRepository>;
  /** Null only for a confirmed absent ref in the authorized repository. */
  readBranch(target: LocalGitHubPublishTarget, branch: string, signal: AbortSignal): Promise<string | null>;
  withPublication<T>(
    operationId: string,
    target: LocalGitHubPublishTarget,
    signal: AbortSignal,
    publish: (publication: LocalGitHubPublication, signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
  /** Include open and closed requests for the exact same-repository head/base pair. */
  findPullRequests(
    target: LocalGitHubPublishTarget,
    branches: { headBranch: string; baseBranch: string },
    signal: AbortSignal,
  ): Promise<readonly Pick<LocalGitHubPullRequest, "number" | "state">[]>;
  readPullRequest(
    target: LocalGitHubPublishTarget,
    number: number,
    signal: AbortSignal,
  ): Promise<LocalGitHubPullRequest>;
}

type Stage = "push" | "pull_request";
type Collision = { status: "collision"; stage: Stage };
type Unavailable = {
  status: "unavailable";
  reason: "invalid_request" | "repository_unavailable" | "base_changed" | "commit_unavailable";
};
export type LocalGitHubPublishResult =
  | { status: "published"; commitSha: string; headBranch: string; pullRequestNumber: number; pullRequestUrl: string }
  | { status: "pushed"; commitSha: string; headBranch: string }
  | Collision
  | Unavailable
  | { status: "indeterminate"; stage: Stage };

class PublicationRefused extends Error {
  constructor(readonly result: Collision | Unavailable) {
    super("Local GitHub publication was refused");
  }
}

export class PublicationCredentialClosureUnconfirmed extends Error {
  constructor() {
    super("The original GitHub publication credential closure is unconfirmed");
  }
}

/** Publish an already approved plan. This path only pushes to a previously absent ref. */
export async function publishLocalReviewedCommit(
  input: LocalGitHubPublishRequest,
  host: LocalGitHubPublishHost,
  signal: AbortSignal,
): Promise<LocalGitHubPublishResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { status: "unavailable", reason: "invalid_request" };
  const { operationId, pack, ...plan } = parsed.data;
  const packBytes = Uint8Array.from(pack);
  let dispatched: Stage | undefined;

  try {
    await requireApprovedTarget(plan, host, signal);
    if (await readHead(plan, host, signal) !== null)
      return { status: "collision", stage: "push" };
    if ((await findPullRequests(plan, host, signal)).length > 0)
      return { status: "collision", stage: "pull_request" };

    return await host.withPublication<LocalGitHubPublishResult>(operationId, plan.target, signal, async (publication, publicationSignal) => {
      await publication.withScratch(async (scratch) => {
        if (await scratch.fetchBase(plan.base) !== plan.base.sha)
          throw new PublicationRefused({ status: "unavailable", reason: "base_changed" });
        const object = await scratch.materializeCommit({ pack: packBytes, commitSha: plan.commit.sha });
        if (object.sha !== plan.commit.sha ||
            object.parentShas.length !== 1 ||
            object.parentShas[0] !== plan.commit.parentSha)
          throw new PublicationRefused({ status: "unavailable", reason: "commit_unavailable" });

        await requireApprovedTarget(plan, host, publicationSignal);
        publicationSignal.throwIfAborted();
        if (dispatched) throw new Error("Local GitHub push already dispatched");
        dispatched = "push";
        await scratch.compareCreatePush({ headBranch: plan.headBranch, commitSha: plan.commit.sha });
      });
      if (!dispatched) return { status: "unavailable", reason: "commit_unavailable" };
      const head = await readHead(plan, host, publicationSignal);
      if (head !== plan.commit.sha) return head === null
        ? { status: "indeterminate", stage: "push" }
        : { status: "collision", stage: "push" };

      const existing = await readExistingPullRequest(plan, host, publicationSignal);
      if (existing) return existing;
      // GitHub accepts ref names for PR creation. Check the ref immediately
      // before dispatch and verify the actual SHA again after creation.
      await requireApprovedTarget(plan, host, publicationSignal);
      if (await readHead(plan, host, publicationSignal) !== plan.commit.sha)
        return { status: "collision", stage: "push" };
      publicationSignal.throwIfAborted();
      dispatched = "pull_request";
      const number = await publication.createDraftPullRequest({
        headBranch: plan.headBranch,
        baseBranch: plan.base.branch,
        title: plan.pullRequest.title,
        body: plan.pullRequest.body,
      });
      const result = await verifyPullRequest(plan, host, number, publicationSignal);
      return result.status === "collision" ? { status: "indeterminate", stage: "pull_request" } : result;
    });
  } catch (error) {
    if (!dispatched && error instanceof PublicationRefused) return error.result;
    if (error instanceof PublicationCredentialClosureUnconfirmed) {
      return { status: "indeterminate", stage: dispatched ?? "push" };
    }
    // A timeout, cancellation, or failed read after dispatch is not proof of no effect.
    return dispatched
      ? { status: "indeterminate", stage: dispatched }
      : { status: "unavailable", reason: "repository_unavailable" };
  }
}

/** Read-only recovery for the original approved plan. Never dispatches another write. */
export async function reconcileLocalReviewedCommitPublish(
  input: LocalGitHubPublishPlan,
  host: LocalGitHubPublishHost,
  signal: AbortSignal,
): Promise<LocalGitHubPublishResult> {
  const parsed = LocalGitHubPublishPlanSchema.safeParse(input);
  if (!parsed.success) return { status: "unavailable", reason: "invalid_request" };
  const plan = parsed.data;
  let headConfirmed = false;
  try {
    await requireApprovedTarget(plan, host, signal);
    const head = await readHead(plan, host, signal);
    if (head === null) return { status: "indeterminate", stage: "push" };
    if (head !== plan.commit.sha) return { status: "collision", stage: "push" };
    headConfirmed = true;
    const existing = await readExistingPullRequest(plan, host, signal);
    if (existing) return existing;
    await requireApprovedTarget(plan, host, signal);
    const currentHead = await readHead(plan, host, signal);
    if (currentHead === null) return { status: "indeterminate", stage: "push" };
    if (currentHead !== plan.commit.sha) return { status: "collision", stage: "push" };
    signal.throwIfAborted();
    return { status: "pushed", commitSha: plan.commit.sha, headBranch: plan.headBranch };
  } catch {
    return { status: "indeterminate", stage: headConfirmed ? "pull_request" : "push" };
  }
}

/** Recheck a previously verified receipt even after the base branch advances. */
export async function readRecordedLocalPullRequest(
  plan: LocalGitHubPublishPlan, number: number, host: LocalGitHubPublishHost, signal: AbortSignal,
): Promise<LocalGitHubPublishResult> {
  try {
    await requireApprovedRepository(plan, host, signal);
    const expectedUrl = pullRequestUrl(plan, number);
    const pr = await host.readPullRequest(plan.target, number, signal);
    signal.throwIfAborted();
    if (pr.number !== number || pr.htmlUrl !== expectedUrl ||
        pr.base.repositoryId !== plan.target.repositoryId || pr.head.repositoryId !== plan.target.repositoryId ||
        pr.base.branch !== plan.base.branch || pr.head.branch !== plan.headBranch ||
        pr.head.sha !== plan.commit.sha)
      return { status: "collision", stage: "pull_request" };
    return {
      status: "published", commitSha: plan.commit.sha, headBranch: plan.headBranch,
      pullRequestNumber: number, pullRequestUrl: expectedUrl,
    };
  } catch {
    return { status: "indeterminate", stage: "pull_request" };
  }
}

async function requireApprovedTarget(
  plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, signal: AbortSignal,
): Promise<void> {
  await requireApprovedRepository(plan, host, signal);
  if (await host.readBranch(plan.target, plan.base.branch, signal) !== plan.base.sha)
    throw new PublicationRefused({ status: "unavailable", reason: "base_changed" });
}

async function requireApprovedRepository(
  plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const current = await host.readRepository(plan.target, signal);
  if (current.accountId !== plan.target.accountId ||
      current.repositoryId !== plan.target.repositoryId ||
      current.owner !== plan.target.owner || current.name !== plan.target.name || current.writable !== true)
    throw new PublicationRefused({ status: "unavailable", reason: "repository_unavailable" });
}

function readHead(plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, signal: AbortSignal) {
  return host.readBranch(plan.target, plan.headBranch, signal);
}

function findPullRequests(plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, signal: AbortSignal) {
  return host.findPullRequests(plan.target, { headBranch: plan.headBranch, baseBranch: plan.base.branch }, signal);
}

async function readExistingPullRequest(
  plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, signal: AbortSignal,
): Promise<LocalGitHubPublishResult | null> {
  const matches = await findPullRequests(plan, host, signal);
  if (matches.length === 0) return null;
  if (matches.length !== 1 || matches[0]?.state !== "open")
    return { status: "collision", stage: "pull_request" };
  return verifyPullRequest(plan, host, matches[0].number, signal);
}

async function verifyPullRequest(
  plan: LocalGitHubPublishPlan, host: LocalGitHubPublishHost, number: number, signal: AbortSignal,
): Promise<LocalGitHubPublishResult> {
  if (!numericId.safeParse(number).success) return { status: "indeterminate", stage: "pull_request" };
  const expectedUrl = pullRequestUrl(plan, number);
  const pr = await host.readPullRequest(plan.target, number, signal);
  if (pr.number !== number || pr.htmlUrl !== expectedUrl || pr.state !== "open" || !pr.draft ||
      pr.title !== plan.pullRequest.title || pr.body !== plan.pullRequest.body ||
      pr.base.repositoryId !== plan.target.repositoryId || pr.head.repositoryId !== plan.target.repositoryId ||
      pr.base.branch !== plan.base.branch || pr.base.sha !== plan.base.sha ||
      pr.head.branch !== plan.headBranch || pr.head.sha !== plan.commit.sha)
    return { status: "collision", stage: "pull_request" };

  await requireApprovedTarget(plan, host, signal);
  if (await readHead(plan, host, signal) !== plan.commit.sha)
    return { status: "collision", stage: "push" };
  signal.throwIfAborted();
  return {
    status: "published",
    commitSha: plan.commit.sha,
    headBranch: plan.headBranch,
    pullRequestNumber: number,
    pullRequestUrl: expectedUrl,
  };
}

function pullRequestUrl(plan: LocalGitHubPublishPlan, number: number): string {
  return ["https://github.com", plan.target.owner, plan.target.name, "pull", String(number)].join("/");
}

function isGitBranch(branch: string): boolean {
  return branch.length > 0 && branch !== "@" && !branch.startsWith("-") &&
    !branch.endsWith(".") && !branch.includes("..") && !branch.includes("@{") &&
    !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(branch) &&
    branch.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

function isBoundedGitPack(pack: Uint8Array): boolean {
  return pack.length >= 32 && pack.length <= MAX_LOCAL_REVIEWED_COMMIT_PACK_BYTES &&
    pack[0] === 0x50 && pack[1] === 0x41 && pack[2] === 0x43 && pack[3] === 0x4b;
}
