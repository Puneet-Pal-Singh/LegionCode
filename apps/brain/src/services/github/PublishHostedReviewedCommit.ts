import { createHash } from "node:crypto";
import type { HostedSavedPublicationRequest, HostedSavedPublicationResult } from "@legioncode/app-server/protocol";
import { z } from "zod";
import type { Env } from "../../types/ai";
import type { UserSessionRecord } from "../AuthService";
import { readDesktopGitHubPublication } from "./DesktopGitHubPublicationReads";
import { createGitHubPublicationDraft, type DesktopGitHubPublicationTargetSchema } from "./GitHubInstallationCredentials";
import {
  readHostedGitHubPublicationLoan,
  HostedGitHubPublicationCredentialClosureUnconfirmed,
  withHostedGitHubPublicationCredential,
} from "./HostedGitHubPublicationBorrow";
import { pushReviewedGitPack, ReviewedGitPackPushError } from "./PushReviewedGitPack";

const sha1 = z.string().regex(/^[a-f0-9]{40}(?![\s\S])/u);
const pullNumber = z.number().int().safe().positive();
const ref = z.object({ repositoryId: pullNumber, branch: z.string(), sha: sha1 });
const pullSummary = z.object({ number: pullNumber, state: z.enum(["open", "closed"]) });
const draftReceipt = pullSummary.extend({
  draft: z.boolean(), htmlUrl: z.string(), title: z.string(), body: z.string(), base: ref, head: ref,
});

type Stage = "push" | "pull_request";
type Published = Extract<HostedSavedPublicationResult, { state: "published" }>;

type ApprovedPublication = Readonly<{
  request: Request;
  env: Env;
  session: UserSessionRecord;
  userId: string;
  target: z.infer<typeof DesktopGitHubPublicationTargetSchema>;
  artifactId: string;
  commitSha: string;
  base: { branch: string; sha: string };
  draft?: { title: string; body: string };
  baseIsCurrent: boolean;
  signal?: AbortSignal;
  assertApprovedBase?(signal: AbortSignal): Promise<void>;
  readReviewedPack?(signal: AbortSignal): Promise<Uint8Array>;
  recordCreatedPullRequest?(number: number): Promise<boolean>;
}>;

export function hostedReviewedPublicationOperationId(
  { userId, target, artifactId, commitSha, base }: Pick<ApprovedPublication, "userId" | "target" | "artifactId" | "commitSha" | "base">,
): string {
  return createHash("sha256").update(JSON.stringify([
    "legioncode-hosted-reviewed-publication-v1", userId, target.repositoryId, artifactId,
    commitSha, base.branch, base.sha,
  ])).digest("hex");
}

/** Write only the exact approved ref and then verify the draft using the user's read authority. */
export async function publishHostedReviewedCommit(
  approved: ApprovedPublication,
  mode: HostedSavedPublicationRequest["action"],
): Promise<HostedSavedPublicationResult> {
  const { request, env, session, userId, target, commitSha, base, draft, assertApprovedBase,
    readReviewedPack, recordCreatedPullRequest } = approved;
  const operationId = hostedReviewedPublicationOperationId(approved);
  const branch = `legioncode/${operationId.slice(0, 32)}`;
  const signal = approved.signal ?? request.signal;
  const pushLoan = { request, env, userId, operationId, target, signal };
  const draftLoan = {
    ...pushLoan,
    operationId: createHash("sha256").update(`legioncode-hosted-reviewed-draft-v1\n${operationId}`).digest("hex"),
  };
  const currentBranch = async (readSignal: AbortSignal) => {
    const result = await readDesktopGitHubPublication({ ...target, userId, operation: "read-branch", branch },
      request, session, env, readSignal);
    return z.object({ sha: sha1.nullable() }).parse(result).sha;
  };
  const findPulls = async (readSignal: AbortSignal) => {
    const result = await readDesktopGitHubPublication({
      ...target, userId, operation: "find-pull-requests", headBranch: branch, baseBranch: base.branch,
    }, request, session, env, readSignal);
    return z.array(pullSummary).max(2).parse(result);
  };
  const verifyDraft = async (number: number, readSignal: AbortSignal, approvedDigest: string, recovery = false): Promise<Published> => {
    const result = await readDesktopGitHubPublication({ ...target, userId, operation: "read-pull-request", number },
      request, session, env, readSignal);
    const receipt = draftReceipt.parse(result);
    const baseChanged = receipt.base.sha !== base.sha;
    if (receipt.number !== number || receipt.state !== "open" || !receipt.draft ||
        draftDigest(receipt) !== approvedDigest ||
        receipt.base.repositoryId !== target.repositoryId || receipt.base.branch !== base.branch || (baseChanged && !recovery) ||
        receipt.head.repositoryId !== target.repositoryId || receipt.head.branch !== branch || receipt.head.sha !== commitSha)
      throw new Error("GitHub draft readback did not match the approved publication");
    return { state: "published", commitSha, branch, pullRequestNumber: number, pullRequestUrl: receipt.htmlUrl, baseChanged };
  };

  let dispatched: Stage | undefined;
  const createDraft = async (): Promise<HostedSavedPublicationResult> => {
    if (!draft || !assertApprovedBase || !recordCreatedPullRequest) return { state: "unavailable" };
    const expectedDraftDigest = draftDigest(draft);
    await assertApprovedBase(signal);
    const result = await withHostedGitHubPublicationCredential<HostedSavedPublicationResult>({
      ...draftLoan, draftSha256: expectedDraftDigest, assertCurrent: () => assertApprovedBase(signal),
    }, async (token, publicationSignal, markDraftDispatch) => {
      // A second approval can finish a positively closed push, but each draft
      // receives one original loan and cannot be dispatched twice.
      if (await currentBranch(publicationSignal) !== commitSha)
        return { state: "collision", stage: "push" };
      if ((await findPulls(publicationSignal)).length > 0)
        return { state: "collision", stage: "pull_request" };
      await assertApprovedBase(publicationSignal);
      if (await currentBranch(publicationSignal) !== commitSha) return { state: "collision", stage: "push" };
      publicationSignal.throwIfAborted();
      dispatched = "pull_request";
      await markDraftDispatch();
      const number = await createGitHubPublicationDraft(target, { ...draft, head: branch, base: base.branch }, token, publicationSignal);
      return await verifyDraft(number, publicationSignal, expectedDraftDigest);
    });
    if (result.state !== "published") return result;
    const closedDraft = await readHostedGitHubPublicationLoan(draftLoan);
    if (closedDraft?.state !== "closed" || closedDraft.draftSha256 !== expectedDraftDigest)
      return { state: "indeterminate", stage: "pull_request" };
    const verified = await verifyDraft(result.pullRequestNumber, signal, closedDraft.draftSha256, true);
    // The reserved locator still supports read-only reconciliation if recording is interrupted.
    return await recordCreatedPullRequest(verified.pullRequestNumber)
      ? verified : { state: "indeterminate", stage: "pull_request" };
  };

  try {
    signal.throwIfAborted();
    const head = await currentBranch(signal);
    if (head !== null && head !== commitSha) return { state: "collision", stage: "push" };
    const pulls = await findPulls(signal);
    if (head !== null) {
      if ((await readHostedGitHubPublicationLoan(pushLoan))?.state !== "closed")
        return { state: "indeterminate", stage: "push" };
      if (pulls.length > 1 || (pulls.length === 1 && pulls[0]!.state !== "open"))
        return { state: "collision", stage: "pull_request" };
      const draftState = await readHostedGitHubPublicationLoan(draftLoan);
      if (pulls.length === 1) {
        if (draftState?.state !== "closed" || !draftState.draftSha256)
          return { state: "indeterminate", stage: "pull_request" };
        dispatched = "pull_request";
        return await verifyDraft(pulls[0]!.number, signal, draftState.draftSha256, true);
      }
      const canCreateDraft = (draftState?.state === "unused" || draftState?.state === "retryable") && approved.baseIsCurrent;
      if (mode === "complete_draft" && canCreateDraft) return await createDraft();
      return { state: "pushed", commitSha, branch, canCreateDraft };
    }
    if (pulls.length > 0) return { state: "collision", stage: "pull_request" };
    if (mode !== "publish") return { state: "indeterminate", stage: "push" };
    if (!approved.baseIsCurrent || !draft || !assertApprovedBase || !readReviewedPack || !recordCreatedPullRequest)
      return { state: "unavailable" };

    const pack = await readReviewedPack(signal);
    await withHostedGitHubPublicationCredential({
      ...pushLoan, assertCurrent: () => assertApprovedBase(signal),
    }, async (token, publicationSignal) => {
      await pushReviewedGitPack({
        target, base, token, commitSha, headBranch: branch, pack, signal: publicationSignal,
        beforeDispatch: async () => {
          await assertApprovedBase(publicationSignal);
          publicationSignal.throwIfAborted();
          dispatched = "push";
        },
      });
    });
    if ((await readHostedGitHubPublicationLoan(pushLoan))?.state !== "closed" || await currentBranch(signal) !== commitSha)
      return { state: "indeterminate", stage: "push" };
    return await createDraft();
  } catch (error) {
    if (dispatched || error instanceof HostedGitHubPublicationCredentialClosureUnconfirmed)
      return { state: "indeterminate", stage: dispatched ?? (mode === "complete_draft" ? "pull_request" : "push") };
    if (error instanceof ReviewedGitPackPushError && error.code === "ref_exists")
      return { state: "collision", stage: "push" };
    return { state: "unavailable" };
  }
}

function draftDigest(draft: { title: string; body: string }): string {
  return createHash("sha256").update(JSON.stringify([draft.title, draft.body])).digest("hex");
}
