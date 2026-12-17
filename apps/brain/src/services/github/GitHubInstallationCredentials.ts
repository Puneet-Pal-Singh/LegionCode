import { Buffer } from "node:buffer";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { z } from "zod";
import type { Env } from "../../types/ai";
import { hasPrivateAlphaAccess } from "../auth/PrivateAlphaAccessPolicy";
import { parseGitHubScopeList } from "./GitHubScopeMatrix";

const API_ORIGIN = "https://api.github.com";
const API_TIMEOUT_MS = 7_500;
const API_BODY_LIMIT = 128 * 1024;
const PULL_REQUEST_API_BODY_LIMIT = 512 * 1024;
const ONE_HOUR_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 60 * 1_000;

const positiveId = z.number().int().safe().positive();
export const DesktopGitHubPublicationDestinationSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u),
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u)
    .refine((name) => name !== "." && name !== ".."),
}).strict();
export const DesktopGitHubPublicationTargetSchema = DesktopGitHubPublicationDestinationSchema.extend({
  accountId: positiveId,
  repositoryId: positiveId,
}).strict();
type Destination = z.infer<typeof DesktopGitHubPublicationDestinationSchema>;
type Target = z.infer<typeof DesktopGitHubPublicationTargetSchema>;

const GitHubUserSchema = z.object({ id: positiveId, login: z.string().min(1) });
const RepositoryIdentitySchema = z.object({
  id: positiveId,
  name: z.string(),
  owner: z.object({ id: positiveId, login: z.string() }),
  archived: z.boolean(),
  disabled: z.boolean(),
});
const UserRepositorySchema = RepositoryIdentitySchema.extend({
  default_branch: z.string().optional(),
  full_name: z.string().optional(),
  private: z.boolean().optional(),
  visibility: z.enum(["public", "private", "internal"]),
  permissions: z.object({ push: z.literal(true) }),
});
const WritePermissionsSchema = z.object({
  contents: z.literal("write"),
  pull_requests: z.literal("write"),
});
const InstallationSchema = z.object({
  id: positiveId,
  app_id: positiveId,
  target_id: positiveId,
  target_type: z.enum(["Organization", "User"]),
  suspended_at: z.null(),
  permissions: WritePermissionsSchema,
});
const InstallationRepositoriesSchema = z.object({
  total_count: z.literal(1),
  repositories: z.tuple([RepositoryIdentitySchema]),
});
const AccessTokenSchema = z.object({
  token: z.string().max(4_096).regex(/^ghs_[A-Za-z0-9_.-]{36,}(?![\s\S])/u),
});
const AccessTokenMetadataSchema = z.object({
  expires_at: z.string().datetime(),
  permissions: WritePermissionsSchema.extend({ metadata: z.literal("read").optional() }).strict(),
});

type Configuration = Readonly<{ appId: number; key: KeyObject }>;
type InstalledCredential = Readonly<{ token: string; expiresAt: string }>;

export class GitHubPublicationAccessDenied extends Error {
  constructor() {
    super("GitHub publication access was denied");
  }
}

export function readGitHubPublicationConfiguration(env: Env): Configuration | null {
  const appId = env.DESKTOP_GITHUB_PUBLICATION_APP_ID;
  const pem = env.DESKTOP_GITHUB_PUBLICATION_APP_PRIVATE_KEY?.trim();
  if (!appId || !/^[1-9][0-9]{0,15}(?![\s\S])/u.test(appId) || !pem || pem.length > 8_192)
    return null;
  const id = positiveId.safeParse(Number(appId));
  if (!id.success) return null;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? { appId: id.data, key } : null;
  } catch {
    return null;
  }
}

/** Read the exact user's publish permission without lending their OAuth token. */
export async function readAuthorizedGitHubPublicationRepository(input: {
  destination: Destination | Target;
  oauthToken: string;
  sessionScopes: string[] | undefined;
  env: Env;
  signal: AbortSignal;
}) {
  const { destination, oauthToken, sessionScopes, env, signal } = input;
  const binding = "repositoryId" in destination ? destination : undefined;
  const user = await githubJson("/user", oauthToken, signal);
  const actor = GitHubUserSchema.parse(user.body);
  if ((binding && actor.id !== binding.accountId) || !hasPrivateAlphaAccess(actor.login, env))
    throw new GitHubPublicationAccessDenied();

  const observed = await githubJson("/repos/" + destination.owner + "/" + destination.name, oauthToken, signal);
  const parsedRepo = UserRepositorySchema.safeParse(observed.body);
  if (!parsedRepo.success) throw new GitHubPublicationAccessDenied();
  const repo = parsedRepo.data;
  if (repo.archived || repo.disabled ||
      repo.owner.login.toLowerCase() !== destination.owner.toLowerCase() ||
      repo.name.toLowerCase() !== destination.name.toLowerCase() ||
      (binding && !matchesRepository(repo, binding)) ||
      !canPublish(sessionScopes, repo.visibility) || !canPublish(observed.scopes, repo.visibility))
    throw new GitHubPublicationAccessDenied();

  const target = DesktopGitHubPublicationTargetSchema.parse({
    accountId: actor.id, repositoryId: repo.id, owner: repo.owner.login, name: repo.name,
  });
  const identity = typeof repo.private === "boolean" &&
    repo.full_name === `${target.owner}/${target.name}`
    ? { id: repo.id, full_name: repo.full_name, private: repo.private }
    : undefined;
  return { target, ownerId: repo.owner.id, defaultBranch: repo.default_branch, identity };
}

/** Use only the user OAuth grant for permission reads. The App credential is
 * minted for the same numeric repository with the two required write grants. */
export async function issueGitHubInstallationCredential(input: {
  configuration: Configuration;
  target: Target;
  oauthToken: string;
  sessionScopes: string[] | undefined;
  env: Env;
  signal: AbortSignal;
  requireCurrentSession: () => Promise<void>;
  beforeMint: () => Promise<void>;
  retainMinted: (token: string, expiresAt: number) => Promise<void>;
  retainForCleanup: (token: string, expiresAt: number) => Promise<void>;
}): Promise<InstalledCredential> {
  const { configuration, target, oauthToken, sessionScopes, env, signal } = input;
  const repoPath = "/repos/" + target.owner + "/" + target.name;
  const { ownerId } = await readAuthorizedGitHubPublicationRepository({
    destination: target, oauthToken, sessionScopes, env, signal,
  });
  const appJwt = createAppJwt(configuration);
  const installationResult = await githubJson(repoPath + "/installation", appJwt, signal);
  const installation = InstallationSchema.parse(installationResult.body);
  if (installation.app_id !== configuration.appId || installation.target_id !== ownerId)
    throw new GitHubPublicationAccessDenied();

  await input.requireCurrentSession();
  await input.beforeMint();
  signal.throwIfAborted();
  // Once dispatched, retain the result even if the caller cancels. If GitHub
  // returns a token, the issuer can revoke it before relinquishing custody.
  const minted = await githubJson(
    "/app/installations/" + installation.id + "/access_tokens",
    appJwt,
    AbortSignal.timeout(API_TIMEOUT_MS),
    { repository_ids: [target.repositoryId], permissions: { contents: "write", pull_requests: "write" } },
  );
  const { token } = AccessTokenSchema.parse(minted.body);
  const metadata = AccessTokenMetadataSchema.safeParse(minted.body);
  const expiresAt = metadata.success ? Date.parse(metadata.data.expires_at) : null;
  const now = Date.now();
  const knownExpiry = expiresAt !== null && expiresAt > now &&
    expiresAt <= now + ONE_HOUR_MS + CLOCK_SKEW_MS ? expiresAt : null;
  // Bound even a malformed expiry using the original receipt time and the
  // installation credential's documented one-hour lifetime.
  const reclaimExpiry = knownExpiry ?? now + ONE_HOUR_MS + CLOCK_SKEW_MS;
  try {
    await input.retainMinted(token, reclaimExpiry);
  } catch (error) {
    // Custody may have failed before the bearer was written. Keep the original
    // in memory through a direct revoke and one emergency custody attempt.
    try {
      await revokeGitHubInstallationCredential(token);
    } catch {
      await input.retainForCleanup(token, reclaimExpiry);
    }
    throw error;
  }
  if (!metadata.success || knownExpiry === null || token.length > 1_024)
    throw new GitHubPublicationAccessDenied();

  const proof = await githubJson("/installation/repositories?per_page=2", token, signal);
  const scope = InstallationRepositoriesSchema.parse(proof.body);
  if (!matchesRepository(scope.repositories[0], target) || scope.repositories[0].owner.id !== ownerId)
    throw new GitHubPublicationAccessDenied();
  await input.requireCurrentSession();
  signal.throwIfAborted();
  return { token, expiresAt: metadata.data.expires_at };
}

/** Revoke a received bearer we could not hand off to Desktop Main. */
export async function revokeGitHubInstallationCredential(token: string): Promise<void> {
  const response = await fetch(API_ORIGIN + "/installation/token", {
    method: "DELETE",
    headers: githubHeaders(token),
    redirect: "manual",
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (response.redirected || response.status !== 204) throw new Error("GitHub installation credential revocation is unconfirmed");
}

function matchesRepository(
  repository: z.infer<typeof RepositoryIdentitySchema>, target: Target,
): boolean {
  return repository.id === target.repositoryId && repository.name === target.name &&
    repository.owner.login === target.owner && !repository.archived && !repository.disabled;
}

function canPublish(scopes: readonly string[] | null | undefined, visibility: "public" | "private" | "internal"): boolean {
  return scopes?.includes("repo") === true ||
    (visibility === "public" && scopes?.includes("public_repo") === true);
}

function createAppJwt({ appId, key }: Configuration): string {
  const now = Math.floor(Date.now() / 1_000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: String(appId), iat: now - 30, exp: now + 5 * 60,
  })).toString("base64url");
  const input = header + "." + claims;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), key).toString("base64url");
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "User-Agent": "LegionCode-Desktop-Publication",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

type GitHubReadOptions = { allowNotFound?: boolean; pullRequests?: boolean };

export function readGitHubPublicationJson(
  path: string, token: string, signal: AbortSignal, options?: GitHubReadOptions,
) {
  return githubJson(path, token, signal, undefined, options);
}

/** Dispatch a draft only inside the original repository's installation loan. */
export async function createGitHubPublicationDraft(
  target: Target,
  draft: { head: string; base: string; title: string; body: string },
  token: string,
  signal: AbortSignal,
): Promise<number> {
  const repository = DesktopGitHubPublicationTargetSchema.parse(target);
  const path = `/repos/${repository.owner}/${repository.name}/pulls`;
  const result = await githubJson(path, token, signal, { ...draft, draft: true, maintainer_can_modify: false }, {
    pullRequests: true,
  });
  if (result.status !== 201) throw new Error("GitHub draft creation is unconfirmed");
  return z.object({ number: positiveId }).parse(result.body).number;
}

async function githubJson(
  path: string, token: string, signal: AbortSignal, payload?: object, options?: GitHubReadOptions,
) {
  if (!path.startsWith("/")) throw new Error("Invalid GitHub publication endpoint");
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]);
  const response = await fetch(API_ORIGIN + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      ...githubHeaders(token),
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    redirect: "manual",
    signal: boundedSignal,
  });
  if (response.redirected || !response.ok) {
    await response.body?.cancel();
    if (!response.redirected && response.status === 404 && payload === undefined && options?.allowNotFound)
      return { status: 404, body: null, scopes: null };
    if ([401, 403, 404].includes(response.status)) throw new GitHubPublicationAccessDenied();
    throw new Error("GitHub publishing service is unavailable");
  }
  return {
    status: response.status,
    body: await readBoundedGitHubPublicationJson(
      response.body, options?.pullRequests ? PULL_REQUEST_API_BODY_LIMIT : API_BODY_LIMIT, boundedSignal,
    ),
    scopes: parseGitHubScopeList(response.headers.get("x-oauth-scopes")),
  };
}

/** Shared by the credential endpoint and its upstream reads. */
export async function readBoundedGitHubPublicationJson(
  body: ReadableStream<Uint8Array> | null, limit: number, signal: AbortSignal,
): Promise<unknown> {
  if (!body) throw new Error("Missing publication body");
  signal.throwIfAborted();
  const reader = body.getReader();
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) throw new Error("Publication body is too large");
      chunks.push(next.value);
    }
    const bytes = Buffer.concat(chunks, length);
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    } finally {
      bytes.fill(0);
      for (const chunk of chunks) chunk.fill(0);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
