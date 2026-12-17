import { decryptToken } from "@legioncode/github-bridge";
import { z } from "zod";
import { userIdFromExternalId } from "@repo/platform-protocol";
import { digestGitHubSnapshotAuthorization } from "../../runtime/task-workspaces/AuthorizedWorkspaceSnapshotCaptureService";
import type { Env } from "../../types/ai";
import {
  DesktopGitHubPublicationDestinationSchema,
  DesktopGitHubPublicationTargetSchema,
  GitHubPublicationAccessDenied,
  readAuthorizedGitHubPublicationRepository,
  readGitHubPublicationJson,
} from "./GitHubInstallationCredentials";
import { getAuthenticatedUserSession, type UserSessionRecord } from "../AuthService";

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

/** Resolve the original numeric repository and unchanged base for a verified
 * saved checkout. This grants no installation credential or write authority. */
export async function readOriginalGitHubPublicationSource(
  source: {
    owner: string; name: string; baseBranch: string; baseSha: string; authorizationContextDigest: string;
  },
  request: Request,
  session: UserSessionRecord,
  env: Env,
  options: { signal?: AbortSignal; observeMovedBase?: true } = {},
) {
  const signal = AbortSignal.any([request.signal, options.signal ?? request.signal, AbortSignal.timeout(5_000)]);
  if (!session.encryptedToken) throw new GitHubPublicationAccessDenied();
  const oauthToken = await decryptToken(session.encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
  const { target, identity } = await readAuthorizedGitHubPublicationRepository({
    destination: DesktopGitHubPublicationDestinationSchema.parse({ owner: source.owner, name: source.name }),
    oauthToken, sessionScopes: session.githubScopes, signal,
  });
  if (!identity || await digestGitHubSnapshotAuthorization(userIdFromExternalId(session.userId), identity) !==
      source.authorizationContextDigest) throw new GitHubPublicationAccessDenied();
  const baseBranch = branch.parse(source.baseBranch);
  const baseSha = objectId.parse(source.baseSha);
  const observedBaseSha = await readPublicationRef(target, baseBranch, oauthToken, signal, options.observeMovedBase === true);
  if (!options.observeMovedBase && observedBaseSha !== baseSha) throw new GitHubPublicationAccessDenied();
  await requireCurrentReadSession(request, session, env, signal);
  return { ...target, baseBranch, baseSha, observedBaseSha };
}

/** These read ports never create, borrow, or return a publication credential. */
export async function readDesktopGitHubPublication(
  input: ReadInput, request: Request, session: UserSessionRecord, env: Env, operationSignal = request.signal,
): Promise<object> {
  const signal = AbortSignal.any([request.signal, operationSignal, AbortSignal.timeout(25_000)]);
  if (!session.encryptedToken) throw new GitHubPublicationAccessDenied();
  const oauthToken = await decryptToken(session.encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
  const repository = await readAuthorizedGitHubPublicationRepository({
    destination: input, oauthToken, sessionScopes: session.githubScopes, signal,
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
      const sha = await readPublicationRef(target, input.branch, oauthToken, signal, true);
      if (sha === null) {
        // Check a known ref with the same grant before treating a masked 404 as absence.
        const defaultBranch = branch.parse(repository.defaultBranch);
        if (input.branch === defaultBranch || !await readPublicationRef(target, defaultBranch, oauthToken, signal))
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

  await requireCurrentReadSession(request, session, env, signal);
  return result;
}

async function readPublicationRef(
  target: Pick<z.infer<typeof DesktopGitHubPublicationTargetSchema>, "owner" | "name">,
  name: string,
  oauthToken: string,
  signal: AbortSignal,
  allowNotFound = false,
) {
  const path = "/repos/" + target.owner + "/" + target.name + "/git/ref/heads/" +
    name.split("/").map(encodeURIComponent).join("/");
  const response = await readGitHubPublicationJson(path, oauthToken, signal, { allowNotFound });
  if (response.status === 404) return null;
  const ref = refSchema.parse(response.body);
  if (ref.ref !== "refs/heads/" + name) throw new GitHubPublicationAccessDenied();
  return ref.object.sha;
}

async function requireCurrentReadSession(request: Request, session: UserSessionRecord, env: Env, signal: AbortSignal) {
  const current = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
  const saved = current?.session.encryptedToken;
  const original = session.encryptedToken;
  if (!current || current.userId !== session.userId || !saved || !original ||
      saved.ciphertext !== original.ciphertext || saved.iv !== original.iv || saved.tag !== original.tag ||
      !current.cloudAccess)
    throw new GitHubPublicationAccessDenied();
  signal.throwIfAborted();
}

function isBranch(name: string): boolean {
  return name.length > 0 && name !== "@" && !name.startsWith("-") && !name.endsWith(".") &&
    !name.includes("..") && !name.includes("@{") && !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(name) &&
    name.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}
