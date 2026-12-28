import {
  PostgresHostedReviewedPublicationRepository,
  type HostedReviewedPublicationLocator,
  type HostedReviewedPublicationScope,
  type HostedReviewedPublicationSessionRecord,
} from "@repo/persistence";
import type { Env } from "../../types/ai";
import { getAuthenticatedUserSession, type UserSessionRecord } from "../AuthService";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import { hostedReviewedPublicationOperationId, publishHostedReviewedCommit } from "./PublishHostedReviewedCommit";

type PullRequestCandidate = { owner: string; repository: string; repositoryId: number; number: number; turnId: string };

function withReceipts<T>(
  env: Env,
  operation: (repository: PostgresHostedReviewedPublicationRepository) => Promise<T>,
): Promise<T> {
  return withBrainPersistenceRepository(env, undefined,
    (client) => new PostgresHostedReviewedPublicationRepository(client), operation);
}

export function reserveHostedReviewedPublication(
  env: Env,
  scope: HostedReviewedPublicationScope,
  locator: HostedReviewedPublicationLocator,
) {
  return withReceipts(env, (repository) => repository.reserve(scope, locator));
}

/** Persist only a PR number already verified by the original publication owner. */
export async function rememberHostedReviewedPullRequest(
  env: Env,
  scope: HostedReviewedPublicationScope,
  locator: HostedReviewedPublicationLocator,
  number: number,
) {
  return withReceipts(env, (repository) => repository.recordPullRequest(scope, locator, number));
}

export async function readHostedReviewedPublicationSummaryCandidates(
  request: Request,
  env: Env,
  userId: string,
  sessionId: string,
): Promise<PullRequestCandidate[]> {
  if (request.signal.aborted) return [];
  try {
    const records = await withReceipts(env, (repository) => repository.listForSession(userId, sessionId));
    const candidates: PullRequestCandidate[] = [];
    const pending: HostedReviewedPublicationSessionRecord[] = [];
    for (const record of records) {
      const { locator } = record;
      if (record.scope.userId !== userId || record.scope.sessionId !== sessionId ||
          locator.operationId !== hostedReviewedPublicationOperationId({ ...locator, userId })) continue;
      if (record.pullRequestNumber === null) pending.push(record);
      else candidates.push(toCandidate(locator, record.pullRequestNumber, record.scope.turnId));
    }
    if (!pending.length || request.signal.aborted) return candidates;

    let session: UserSessionRecord | undefined;
    try {
      const actor = await getAuthenticatedUserSession(request, env);
      if (actor?.userId === userId) session = actor.session;
    } catch { /* The ordinary summary can still read finalized candidates. */ }
    if (!session) return candidates;

    // Keep optional reconciliation bounded when a chat has many old attempts.
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
    for (const { locator, scope } of pending) {
      if (signal.aborted) break;
      try {
        const result = await publishHostedReviewedCommit({
          ...locator, request, env, session, userId, signal, baseIsCurrent: false,
        }, "lookup");
        if (result.state === "published" && result.commitSha === locator.commitSha) {
          candidates.push(toCandidate(locator, result.pullRequestNumber, scope.turnId));
        }
      } catch { /* An unavailable original does not hide other verified PRs. */ }
    }
    return candidates;
  } catch {
    return [];
  }
}

function toCandidate({ target }: HostedReviewedPublicationLocator, number: number, turnId: string): PullRequestCandidate {
  return { owner: target.owner, repository: target.name, repositoryId: target.repositoryId, number, turnId };
}
