import type { ReviewedCommitExportRequest } from "./local-reviewed-commit-export";
import {
  publishLocalReviewedCommit, reconcileLocalReviewedCommitPublish,
  type LocalGitHubPublishHost, type LocalGitHubPublishPlan, type LocalGitHubPublishResult,
  type LocalGitHubRepository,
} from "./local-github-publish-operation";
import { createLocalPublicationJournal, localPublicationBranch, localPublicationId } from "./local-publication-journal";

export type LocalReviewedCommitPublicationInput = ReviewedCommitExportRequest & {
  repository: string;
  baseBranch: string;
  title: string;
  body: string;
};

export type LocalReviewedCommitPublicationResult =
  | { status: "published"; number: number; url: string }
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
  return {
    async publish(
      input: LocalReviewedCommitPublicationInput,
      confirm: (approvedPlan: LocalGitHubPublishPlan, signal: AbortSignal) => Promise<boolean>,
      callerSignal: AbortSignal,
    ): Promise<LocalReviewedCommitPublicationResult> {
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(180_000)]);
      let reservedId: string | undefined;
      try {
        const [owner, name, extra] = input.repository.split("/");
        if (!owner || !name || extra !== undefined) return { status: "unavailable" };
        const { writable, ...target } = await options.host.inspectDestination({ owner, name }, signal);
        if (!writable) return { status: "unavailable" };
        const baseSha = await options.host.readBranch(target, input.baseBranch, signal);
        if (!baseSha || baseSha === input.commitSha || baseSha.length !== input.commitSha.length)
          return { status: "unavailable" };
        const operationId = localPublicationId({
          repositoryId: target.repositoryId, baseBranch: input.baseBranch, commitSha: input.commitSha,
        });
        if (await journal.read(operationId)) return { status: "indeterminate", operationId };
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
        const { turnId, artifactId, commitSha } = input;
        const reviewed = await options.exportReviewedCommit({ turnId, artifactId, commitSha }, signal);
        if (reviewed.commitSha !== plan.commit.sha || reviewed.parentSha !== plan.commit.parentSha)
          return { status: "unavailable" };
        signal.throwIfAborted();
        if (!await journal.reserve(plan)) return { status: "indeterminate", operationId };
        reservedId = operationId;
        return present(await publishLocalReviewedCommit({ ...plan, operationId, pack: reviewed.pack }, options.host, signal), operationId);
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
        return present(await reconcileLocalReviewedCommitPublish(plan, options.host, signal), operationId);
      } catch {
        return { status: "indeterminate", operationId };
      }
    },
  };
}

function present(result: LocalGitHubPublishResult, operationId: string): LocalReviewedCommitPublicationResult {
  switch (result.status) {
    case "published": return { status: "published", number: result.pullRequestNumber, url: result.pullRequestUrl };
    case "pushed": return { status: "pushed", operationId };
    case "indeterminate": return { status: "indeterminate", operationId };
    case "collision": return { status: "collision" };
    case "unavailable": return { status: "unavailable" };
  }
}
