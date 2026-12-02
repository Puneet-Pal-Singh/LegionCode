import { decryptToken } from "@legioncode/github-bridge";
import { z } from "zod";
import type { Env } from "../../types/ai";
import {
  DesktopGitHubPublicationDestinationSchema,
  DesktopGitHubPublicationTargetSchema,
  GitHubPublicationAccessDenied,
  readAuthorizedGitHubPublicationRepository,
  readGitHubPublicationJson,
} from "./GitHubInstallationCredentials";
import { getAuthenticatedUserSession, type UserSessionRecord } from "../AuthService";
import { hasPrivateAlphaAccess } from "../auth/PrivateAlphaAccessPolicy";

const requestUser = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const positiveId = z.number().int().safe().positive();
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const branch = z.string().max(240).refine(isBranch);
const publicationBranch = z.string().regex(/^legioncode\/[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/u);
const readTarget = DesktopGitHubPublicationTargetSchema.extend({ userId: requestUser });
export const desktopGitHubPublicationReadSchema = z.discriminatedUnion("operation", [
  DesktopGitHubPublicationDestinationSchema.extend({
    userId: requestUser,
    operation: z.literal("inspect-repository"),
  }).strict(),
  readTarget.extend({ operation: z.literal("read-repository") }).strict(),
  readTarget.extend({ operation: z.literal("read-branch"), branch }).strict(),
  readTarget.extend({
    operation: z.literal("find-pull-requests"), headBranch: publicationBranch, baseBranch: branch,
  }).strict(),
  readTarget.extend({ operation: z.literal("read-pull-request"), number: positiveId }).strict(),
]);

const refSchema = z.object({
  ref: z.string().max(251),
  object: z.object({ type: z.literal("commit"), sha: objectId }),
});
const pullRequestRefSchema = z.object({
  ref: branch,
  repo: z.object({ id: positiveId }).nullable(),
});
const pullRequestSummarySchema = z.object({
  number: positiveId,
  state: z.enum(["open", "closed"]),
  base: pullRequestRefSchema,
  head: pullRequestRefSchema,
});
const pullRequestSchema = pullRequestSummarySchema.extend({
  html_url: z.string().max(256),
  draft: z.boolean(),
  title: z.string().max(256),
  body: z.string().max(32_768).nullable(),
  base: pullRequestRefSchema.extend({ sha: objectId }),
  head: pullRequestRefSchema.extend({ sha: objectId }),
});

type ReadInput = z.infer<typeof desktopGitHubPublicationReadSchema>;

/** These read ports never create, borrow, or return a publication credential. */
export async function readDesktopGitHubPublication(
  input: ReadInput, request: Request, session: UserSessionRecord, env: Env,
): Promise<object> {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
  const oauthToken = await decryptToken(session.encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
  const repository = await readAuthorizedGitHubPublicationRepository({
    destination: input, oauthToken, sessionScopes: session.githubScopes, env, signal,
  });
  const { target } = repository;
  const repoPath = "/repos/" + target.owner + "/" + target.name;
  let result: object;
  switch (input.operation) {
    case "inspect-repository":
    case "read-repository":
      result = { ...target, writable: true };
      break;
    case "read-branch": {
      const readRef = async (name: string, allowNotFound = false) => {
        const path = repoPath + "/git/ref/heads/" + name.split("/").map(encodeURIComponent).join("/");
        const response = await readGitHubPublicationJson(path, oauthToken, signal, { allowNotFound });
        if (response.status === 404) return null;
        const ref = refSchema.parse(response.body);
        if (ref.ref !== "refs/heads/" + name) throw new GitHubPublicationAccessDenied();
        return ref.object.sha;
      };
      const sha = await readRef(input.branch, true);
      if (sha === null) {
        // Check a known ref with the same grant before treating a masked 404 as absence.
        const defaultBranch = branch.parse(repository.defaultBranch);
        if (input.branch === defaultBranch || !await readRef(defaultBranch))
          throw new GitHubPublicationAccessDenied();
      }
      result = { sha };
      break;
    }
    case "find-pull-requests": {
      const query = new URLSearchParams({
        state: "all", head: target.owner + ":" + input.headBranch, base: input.baseBranch, per_page: "2",
      });
      const response = await readGitHubPublicationJson(repoPath + "/pulls?" + query, oauthToken, signal, {
        pullRequests: true,
      });
      const pulls = z.array(pullRequestSummarySchema).max(2).parse(response.body);
      result = pulls.map((pull) => {
        if (pull.base.repo?.id !== target.repositoryId || pull.head.repo?.id !== target.repositoryId ||
            pull.base.ref !== input.baseBranch || pull.head.ref !== input.headBranch)
          throw new GitHubPublicationAccessDenied();
        return { number: pull.number, state: pull.state };
      });
      break;
    }
    case "read-pull-request": {
      const response = await readGitHubPublicationJson(repoPath + "/pulls/" + input.number, oauthToken, signal, {
        pullRequests: true,
      });
      const pull = pullRequestSchema.parse(response.body);
      const expectedUrl = "https://github.com/" + target.owner + "/" + target.name + "/pull/" + input.number;
      if (pull.number !== input.number || pull.html_url !== expectedUrl ||
          pull.base.repo?.id !== target.repositoryId || pull.head.repo?.id !== target.repositoryId ||
          !publicationBranch.safeParse(pull.head.ref).success)
        throw new GitHubPublicationAccessDenied();
      result = {
        number: pull.number,
        htmlUrl: pull.html_url,
        state: pull.state,
        draft: pull.draft,
        title: pull.title,
        body: pull.body ?? "",
        base: { repositoryId: pull.base.repo.id, branch: pull.base.ref, sha: pull.base.sha },
        head: { repositoryId: pull.head.repo.id, branch: pull.head.ref, sha: pull.head.sha },
      };
      break;
    }
  }

  const current = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
  const saved = current?.session.encryptedToken;
  const original = session.encryptedToken;
  if (!current || current.userId !== session.userId || !saved ||
      saved.ciphertext !== original.ciphertext || saved.iv !== original.iv || saved.tag !== original.tag ||
      !hasPrivateAlphaAccess(current.session.login, env))
    throw new GitHubPublicationAccessDenied();
  signal.throwIfAborted();
  return result;
}

function isBranch(name: string): boolean {
  return name.length > 0 && name !== "@" && !name.startsWith("-") && !name.endsWith(".") &&
    !name.includes("..") && !name.includes("@{") && !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(name) &&
    name.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}
