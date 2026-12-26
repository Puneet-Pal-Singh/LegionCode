import { z } from "zod";

// Static query only. GitHub resolves requiredness for this PR, including legacy
// commit statuses. A rollup alone cannot prove that every required job exists.
export const readinessQuery = `query Readiness($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      baseRefOid headRefOid isDraft mergeStateStatus reviewDecision
      reviewThreads(first: 100) {
        pageInfo { hasNextPage }
        nodes { isResolved isOutdated }
      }
      statusCheckRollup {
        contexts(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            ... on CheckRun { name status conclusion isRequired(pullRequestNumber: $number) }
            ... on StatusContext { context state isRequired(pullRequestNumber: $number) }
          }
        }
      }
    }
  }
}`;

const pageInfo = z.object({ hasNextPage: z.boolean() });
const response = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        headRefOid: z.string(),
        baseRefOid: z.string(),
        isDraft: z.boolean(),
        mergeStateStatus: z.string(),
        reviewDecision: z.string().nullable(),
        reviewThreads: z.object({
          pageInfo,
          nodes: z
            .array(
              z.object({ isResolved: z.boolean(), isOutdated: z.boolean() }),
            )
            .max(100),
        }),
        statusCheckRollup: z
          .object({
            contexts: z.object({
              pageInfo,
              nodes: z
                .array(
                  z.union([
                    z.object({
                      name: z.string(),
                      status: z.string(),
                      conclusion: z.string().nullable(),
                      isRequired: z.boolean(),
                    }),
                    z.object({
                      context: z.string(),
                      state: z.string(),
                      isRequired: z.boolean(),
                    }),
                  ]),
                )
                .max(100),
            }),
          })
          .nullable(),
      }),
    }),
  }),
});

export function pullRequestReadiness(
  data: unknown,
  head: string,
  base?: string | null,
) {
  const parsed = response.safeParse(data);
  if (!parsed.success)
    return {
      coverage:
        "Incomplete GitHub response. Verify review and required contexts separately.",
    };
  const pr = parsed.data.data.repository.pullRequest;
  if (!base || head !== pr.headRefOid || base !== pr.baseRefOid) {
    return {
      coverage:
        "PR refs changed or missing. Refresh before making any decision.",
    };
  }
  const contexts = pr.statusCheckRollup?.contexts;
  const required = contexts?.nodes.filter((job) => job.isRequired);
  const unresolved = pr.reviewThreads.nodes.filter(
    (thread) => !thread.isResolved,
  );
  return {
    isDraft: pr.isDraft,
    mergeStateStatus: pr.mergeStateStatus,
    reviewDecision: pr.reviewDecision,
    unresolvedThreadCount: unresolved.length,
    outdatedUnresolvedCount: unresolved.filter((thread) => thread.isOutdated)
      .length,
    moreThreads: pr.reviewThreads.pageInfo.hasNextPage,
    moreContexts: contexts?.pageInfo.hasNextPage ?? null,
    requiredContexts: required?.slice(0, 30) ?? null,
    requiredListTruncated: required
      ? required.length > 30 || contexts?.pageInfo.hasNextPage
      : null,
  };
}
