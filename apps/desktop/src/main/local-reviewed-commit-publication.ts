import type { DesktopLocalPublicationPreflightRejection } from "../shared/local-publication";
import type { ReviewedCommitExportRequest } from "./local-reviewed-commit-export";
import {
  publishLocalReviewedCommit, readRecordedLocalPullRequest, reconcileLocalReviewedCommitPublish,
  type LocalGitHubPublishHost, type LocalGitHubPublishPlan, type LocalGitHubPublishResult,
  type LocalGitHubRepository,
} from "./local-github-publish-operation";
import {
  createLocalPublicationJournal, localPublicationBranch, localPublicationId, type LocalPublicationOrigin,
} from "./local-publication-journal";

export type LocalReviewedCommitPublicationInput = ReviewedCommitExportRequest & {
  repository: string;
  baseBranch: string;
  title: string;
  body: string;
};

export type LocalReviewedCommitPublicationResult =
  | { status: "published"; number: number; url: string; commitSha: string }
  | { status: "pushed" | "indeterminate"; operationId: string }
  | { status: "cancelled" | "unavailable" | "collision" };

type PublicationHost = LocalGitHubPublishHost & {
  inspectDestination(repo: { owner: string; name: string }, signal: AbortSignal): Promise<LocalGitHubRepository>;
};

/** Trusted Main owner for user approval, durable intent, and a single dispatch. */
export function createLocalReviewedCommitPublication(options: {
  userData: string;
  host: PublicationHost;
  exportReviewedCommit(request: ReviewedCommitExportRequest, signal: AbortSignal): Promise<{
    commitSha: string;
    parentSha: string;
    pack: Uint8Array<ArrayBuffer>;
  }>;
}) {
  const journal = createLocalPublicationJournal(options.userData);
  async function present(result: LocalGitHubPublishResult, operationId: string): Promise<LocalReviewedCommitPublicationResult> {
    switch (result.status) {
      case "published":
        // Losing the local receipt must not hide the exact PR we just verified.
        await journal.recordPublishedPullRequest(operationId, result.pullRequestNumber).catch(() => undefined);
        return { status: "published", number: result.pullRequestNumber, url: result.pullRequestUrl, commitSha: result.commitSha };
      case "pushed": return { status: "pushed", operationId };
      case "indeterminate": return { status: "indeterminate", operationId };
      case "collision": return { status: "collision" };
      case "unavailable": return { status: "unavailable" };
    }
  }
  async function reconcilePlan(operationId: string, plan: LocalGitHubPublishPlan, signal: AbortSignal) {
    const number = await journal.readPublishedPullRequest(operationId);
    const result = number === null
      ? await reconcileLocalReviewedCommitPublish(plan, options.host, signal)
      : await readRecordedLocalPullRequest(plan, number, options.host, signal);
    return present(result, operationId);
  }
  return {
    async readForReview(
      origin: LocalPublicationOrigin,
      callerSignal: AbortSignal,
    ): Promise<LocalReviewedCommitPublicationResult | { status: "no-recorded-publication" }> {
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(30_000)]);
      try {
        signal.throwIfAborted();
        const operationId = await journal.readPublicationForReview(origin);
        if (operationId === null) return { status: "no-recorded-publication" };
        const plan = await journal.read(operationId);
        if (!plan || plan.commit.sha !== origin.commitSha) return { status: "unavailable" };
        return await reconcilePlan(operationId, plan, signal);
      } catch {
        return { status: "unavailable" };
      }
    },
    async publish(
      input: LocalReviewedCommitPublicationInput,
      account: Pick<LocalPublicationOrigin, "target" | "accountId">,
      confirm: (approvedPlan: LocalGitHubPublishPlan, signal: AbortSignal) => Promise<boolean>,
      callerSignal: AbortSignal,
    ): Promise<LocalReviewedCommitPublicationResult | DesktopLocalPublicationPreflightRejection> {
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(180_000)]);
      let reservedId: string | undefined;
      try {
        const [owner, name, extra] = input.repository.split("/");
        if (!owner || !name || extra !== undefined) return { status: "unavailable" };
        const { turnId, artifactId, commitSha } = input;
        const origin = { ...account, turnId, artifactId, commitSha };
        signal.throwIfAborted();
        const indexed = await journal.readPublicationForReview(origin);
        if (indexed !== null) {
          reservedId = indexed;
          const original = await journal.read(indexed);
          if (!original || original.commit.sha !== commitSha) return { status: "indeterminate", operationId: indexed };
          if (original.target.owner.toLowerCase() !== owner.toLowerCase() ||
              original.target.name.toLowerCase() !== name.toLowerCase() || original.base.branch !== input.baseBranch)
            return { status: "collision" };
          return await reconcilePlan(indexed, original, signal);
        }
        // These reads can reject the proposed destination before any publication intent or write.
        const repository = await options.host.inspectDestination({ owner, name }, signal).catch(() => null);
        signal.throwIfAborted();
        if (!repository?.writable) return { status: "preflight-rejected", reason: "repository-unavailable" };
        const { writable: _, ...target } = repository;
        const operationId = localPublicationId({
          repositoryId: target.repositoryId, baseBranch: input.baseBranch, commitSha: input.commitSha,
        });
        const previous = await journal.read(operationId);
        if (previous) {
          reservedId = operationId;
          return await reconcilePlan(operationId, previous, signal);
        }
        const baseSha = await options.host.readBranch(target, input.baseBranch, signal).catch(() => null);
        signal.throwIfAborted();
        if (!baseSha) return { status: "preflight-rejected", reason: "base-unavailable" };
        if (baseSha === input.commitSha || baseSha.length !== input.commitSha.length)
          return { status: "preflight-rejected", reason: "base-mismatch" };
        const plan: LocalGitHubPublishPlan = {
          target,
          base: { branch: input.baseBranch, sha: baseSha },
          headBranch: localPublicationBranch(operationId),
          commit: { sha: input.commitSha, parentSha: baseSha },
          pullRequest: { title: input.title, body: input.body },
        };
        signal.throwIfAborted();
        if (!await confirm(plan, signal)) return { status: "cancelled" };
        signal.throwIfAborted();
        const reviewed = await options.exportReviewedCommit({ turnId, artifactId, commitSha }, signal);
        signal.throwIfAborted();
        if (reviewed.commitSha !== plan.commit.sha) return { status: "unavailable" };
        if (reviewed.parentSha !== plan.commit.parentSha)
          return { status: "preflight-rejected", reason: "base-mismatch" };
        if (!await journal.reserve(plan)) return { status: "indeterminate", operationId };
        reservedId = operationId;
        if (!await journal.recordPublicationForReview(origin, operationId)) return { status: "collision" };
        const result = await publishLocalReviewedCommit({ ...plan, operationId, pack: reviewed.pack }, options.host, signal);
        return await present(result, operationId);
      } catch {
        return reservedId ? { status: "indeterminate", operationId: reservedId } : { status: "unavailable" };
      }
    },
    async reconcile(operationId: string, callerSignal: AbortSignal): Promise<LocalReviewedCommitPublicationResult> {
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(30_000)]);
      try {
        signal.throwIfAborted();
        const plan = await journal.read(operationId);
        if (!plan) return { status: "unavailable" };
        return await reconcilePlan(operationId, plan, signal);
      } catch {
        return { status: "indeterminate", operationId };
      }
    },
  };
}
