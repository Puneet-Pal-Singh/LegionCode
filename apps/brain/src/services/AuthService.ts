/**
 * AuthService
 *
 * Shared authentication utilities for opaque cookie sessions.
 */

import {
  DatabaseConfigurationError,
  persistenceMigrations,
  PostgresIdentitySessionRepository,
  PostgresMigrationLedger,
  PostgresMigrationRunner,
  readWorkerDatabaseConfig,
  withPostgresSqlClient,
  type DatabaseMigrationsMode,
  type IdentityProvider, type ProviderIdentity,
  type IdentitySessionRecord,
  type IdentitySessionRepository,
  type SqlClient,
  type WorkspaceBootstrapRecord,
  type WorkerDatabaseConfig,
} from "@repo/persistence";
import {
  GitHubAPIClient,
  decryptToken,
  type EncryptedToken,
} from "@legioncode/github-bridge";
import type { GitCommitIdentityState } from "@repo/shared-types";
import { DependencyError } from "../domain/errors";
import { z } from "zod";
import { resolveGitHubScopeBoundary } from "./github/GitHubScopeMatrix";
import { hasCloudAccess } from "./auth/PrivateAlphaAccessPolicy";
import type { Env } from "../types/ai";
import { withWorkspaceRepository } from "./workspaces/WorkspacePersistenceFactory";

const SESSION_COOKIE_NAME = "legioncode_session";
const AUTH_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const AUTH_SESSION_TTL_MS = AUTH_SESSION_TTL_SECONDS * 1000;
const SESSION_TOKEN_BYTES = 32;

export interface UserSessionRecord {
  userId: string;
  login: string;
  avatar: string;
  email: string | null;
  name?: string | null;
  githubScopes?: string[];
  encryptedToken?: EncryptedToken;
  providers?: IdentityProvider[];
  createdAt: number;
  commitIdentity?: GitCommitIdentityState;
  workspaceId?: string;
  defaultWorkspaceId?: string;
  workspaceIds?: string[];
}

export interface AuthResult {
  client: GitHubAPIClient;
  userId: string;
  session: UserSessionRecord;
}

export class SessionStoreUnavailableError extends Error {
  constructor() {
    super("Session store is temporarily unavailable. Please retry.");
    this.name = "SessionStoreUnavailableError";
  }
}

export function isSessionStoreUnavailableError(
  error: unknown,
): error is SessionStoreUnavailableError {
  return error instanceof SessionStoreUnavailableError;
}

export function createSessionCookie(token: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${AUTH_SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function createExpiredSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;
}

export function extractSessionToken(request: Request): string | null {
  const cookie = request.headers.get("Cookie");
  if (!cookie) {
    return null;
  }

  const match = cookie.match(/(?:^|;\s*)legioncode_session=([^;]+)/);
  if (!match?.[1]) {
    return null;
  }

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export async function signIn(env: Env, identity: ProviderIdentity) {
  const now = new Date();
  const { token, sessionHash, expiresAt } = await createOpaqueSessionCredentials(now);
  await withIdentitySessionRepository(env, (repository) => {
    if (!repository.signIn) throw new SessionStoreUnavailableError();
    return repository.signIn({ ...identity, sessionHash, sessionExpiresAt: expiresAt, now: now.toISOString() });
  });
  return token;
}

export function changeIdentity(env: Env, userId: string, action: ProviderIdentity | IdentityProvider | "repositories") {
  return withIdentitySessionRepository(env, (repository) => {
    if (!repository.link || !repository.remove) throw new SessionStoreUnavailableError();
    return typeof action === "string" ? repository.remove(userId, action) : repository.link(userId, action);
  });
}

export async function verifySessionToken(
  token: string,
  env: Env,
): Promise<string | null> {
  const session = await findSessionByToken(env, token);
  return session?.userId ?? null;
}

export async function getGitHubClient(
  request: Request,
  env: Env,
): Promise<AuthResult | null> {
  const authenticatedSession = await getAuthenticatedUserSession(request, env);
  if (!authenticatedSession?.session.encryptedToken) {
    return null;
  }

  const { userId, session } = authenticatedSession;
  const accessToken = await decryptToken(
    authenticatedSession.session.encryptedToken,
    env.GITHUB_TOKEN_ENCRYPTION_KEY,
  );

  return {
    client: new GitHubAPIClient(accessToken),
    userId,
    session,
  };
}

export async function getAuthenticatedUserSession(
  request: Request,
  env: Env,
  options: { warnOnMissingCookie?: boolean } = {},
): Promise<{ userId: string; session: UserSessionRecord; cloudAccess: boolean } | null> {
  const sessionToken = extractSessionToken(request);
  if (!sessionToken) {
    if (options.warnOnMissingCookie ?? true) {
      console.warn("[auth/session] missing session cookie on request");
    }
    return null;
  }

  const session = await findSessionByToken(env, sessionToken);
  if (!session) {
    console.warn("[auth/session] session cookie failed verification");
    return null;
  }

  const cloudAccess = await hasUserCloudAccess(request, env, session.userId);
  return { userId: session.userId, session, cloudAccess };
}

export async function hasUserCloudAccess(request: Request, env: Env, userId: string): Promise<boolean> {
  return hasCloudAccess(request, env, (logins) =>
    withIdentitySessionRepository(env, async (repository) =>
      await repository.hasCloudInvitation?.(userId, logins) ?? false,
    ),
  );
}

export async function getUserSessionByUserId(
  env: Env,
  userId: string,
): Promise<UserSessionRecord | null> {
  return await readSessionRecord(env, (repository, now) =>
    repository.findLatestGitHubSessionByUserId(userId, now),
  );
}

/** The link and credential must come from one active identity snapshot. */
export async function readIssueAccess(env: Env, owner: string, runId: string) {
  try {
    const session = await withIdentitySessionRepository(env, repository =>
      repository.findLatestGitHubSessionByUserId(owner, new Date().toISOString()));
    if (!session || session.userId !== owner || !session.encryptedToken ||
        !z.string().uuid().safeParse(session.githubLinkId).success ||
        !Array.isArray(session.githubScopes) || resolveGitHubScopeBoundary({
          plugin: "github", action: "issue_get", persistedScopes: session.githubScopes,
        })) return null;
    const binding = await hashSecret(JSON.stringify(["github_issue_get", owner, runId, session.githubLinkId]));
    const token = await decryptToken(session.encryptedToken, env.GITHUB_TOKEN_ENCRYPTION_KEY);
    return token.trim() ? { binding, token } : null;
  } catch {
    // Never propagate identity store or credential diagnostics to the tool.
    return null;
  }
}

export async function deleteAuthenticatedAccount(request: Request, env: Env, owner: string) {
  const token = extractSessionToken(request);
  if (!token) return "changed" as const;
  const hash = await hashSessionToken(token);
  return withIdentitySessionRepository(env, repository => {
    if (!repository.deleteAccount) throw new SessionStoreUnavailableError();
    return repository.deleteAccount(owner, hash);
  });
}

export async function revokeAuthenticatedSession(
  request: Request,
  env: Env,
): Promise<void> {
  const sessionToken = extractSessionToken(request);
  if (!sessionToken) {
    return;
  }

  const sessionHash = await hashSessionToken(sessionToken);
  await withIdentitySessionRepository(env, (repository) =>
    repository.revokeSession(sessionHash, new Date().toISOString()),
  );
}

export async function hashSessionToken(token: string): Promise<string> {
  return await hashSecret(token);
}

async function findSessionByToken(
  env: Env,
  token: string,
): Promise<UserSessionRecord | null> {
  const sessionHash = await hashSessionToken(token);
  return await readSessionRecord(env, (repository, now) =>
    repository.findSessionByHash(sessionHash, now),
  );
}

export async function redeemBrowserApprovedSession(
  env: Env,
  sourceSessionHash: string,
  approvedUserId: string,
  desktopSessionToken: string,
  approvalExpiresAt: string,
): Promise<string | null> {
  const credentials = await createOpaqueSessionCredentials(new Date(), desktopSessionToken);
  const created = await withAuthPostgresClient(env, async (client) =>
    new PostgresIdentitySessionRepository(client).createDesktopSession({
      sourceSessionHash,
      approvedUserId,
      sessionHash: credentials.sessionHash,
      sessionExpiresAt: credentials.expiresAt,
      approvalExpiresAt,
    }),
  );
  return created ? credentials.token : null;
}

async function readSessionRecord(
  env: Env,
  read: (
    repository: IdentitySessionRepository,
    now: string,
  ) => Promise<IdentitySessionRecord | null>,
): Promise<UserSessionRecord | null> {
  try {
    const now = new Date().toISOString();
    const record = await withIdentitySessionRepository(env, (repository) =>
      read(repository, now),
    );
    return record ? await mapIdentitySession(env, record) : null;
  } catch (error) {
    console.warn("[auth/session] failed to read session record", {
      error: formatUnknownError(error),
    });
    throw new SessionStoreUnavailableError();
  }
}

export async function withIdentitySessionRepository<T>(
  env: Env,
  callback: (repository: IdentitySessionRepository) => Promise<T>,
): Promise<T> {
  if (env.AUTH_IDENTITY_REPOSITORY) {
    return await callback(env.AUTH_IDENTITY_REPOSITORY);
  }

  return await withAuthPostgresClient(env, (client) =>
    callback(new PostgresIdentitySessionRepository(client)),
  );
}

async function withAuthPostgresClient<T>(
  env: Env,
  callback: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const databaseConfig = readBrainDatabaseConfig(env);
  return await withPostgresSqlClient(
    databaseConfig.connectionString,
    async (client) => {
      await runAutomaticMigrations(databaseConfig.migrationsMode, client);
      return await callback(client);
    },
  );
}

async function createOpaqueSessionCredentials(
  now: Date,
  token = generateOpaqueSessionToken(),
): Promise<{ token: string; sessionHash: string; expiresAt: string }> {
  return {
    token,
    sessionHash: await hashSessionToken(token),
    expiresAt: new Date(now.getTime() + AUTH_SESSION_TTL_MS).toISOString(),
  };
}

function readBrainDatabaseConfig(env: Env): WorkerDatabaseConfig {
  try {
    return readWorkerDatabaseConfig(env);
  } catch (error) {
    if (error instanceof DatabaseConfigurationError) {
      throw new DependencyError(error.message, error.code, false);
    }

    throw error;
  }
}

async function runAutomaticMigrations(
  migrationsMode: DatabaseMigrationsMode,
  client: SqlClient,
): Promise<void> {
  if (migrationsMode !== "auto") {
    return;
  }

  const runner = new PostgresMigrationRunner(
    client,
    new PostgresMigrationLedger(),
  );
  await runner.runPending(persistenceMigrations);
}

function generateOpaqueSessionToken(): string {
  const bytes = new Uint8Array(SESSION_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function hashSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret),
  );
  return bytesToHex(new Uint8Array(digest));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function mapIdentitySession(
  env: Env,
  record: IdentitySessionRecord,
): Promise<UserSessionRecord> {
  const workspaceClaims = readWorkspaceClaims(record);
  const session = {
    userId: record.userId,
    login: record.login,
    avatar: record.avatar,
    email: record.email,
    name: record.name,
    providers: record.providers,
    githubScopes: record.githubScopes,
    encryptedToken: record.encryptedToken,
    createdAt: record.createdAt,
    ...workspaceClaims,
  };

  return await enrichWorkspaceClaims(env, session);
}

function readWorkspaceClaims(
  record: IdentitySessionRecord,
): Pick<
  UserSessionRecord,
  "workspaceId" | "defaultWorkspaceId" | "workspaceIds"
> {
  return {
    workspaceId: record.workspaceId,
    defaultWorkspaceId: record.defaultWorkspaceId,
    workspaceIds: record.workspaceIds,
  };
}

async function enrichWorkspaceClaims(
  env: Env,
  session: UserSessionRecord,
): Promise<UserSessionRecord> {
  if (!shouldReadWorkspaceClaims(env, session)) {
    return session;
  }

  const selection = await withWorkspaceRepository(env, (repository) =>
    repository.findWorkspaceSelection(session.userId),
  );
  return selection ? applyWorkspaceSelection(session, selection) : session;
}

function shouldReadWorkspaceClaims(
  env: Env,
  session: UserSessionRecord,
): boolean {
  if (session.workspaceId || session.defaultWorkspaceId) {
    return false;
  }

  return Boolean(env.AUTH_WORKSPACE_REPOSITORY || !env.AUTH_IDENTITY_REPOSITORY);
}

function applyWorkspaceSelection(
  session: UserSessionRecord,
  selection: WorkspaceBootstrapRecord,
): UserSessionRecord {
  return {
    ...session,
    workspaceId: selection.workspace.id,
    defaultWorkspaceId: selection.workspace.id,
    workspaceIds: [selection.workspace.id],
  };
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
