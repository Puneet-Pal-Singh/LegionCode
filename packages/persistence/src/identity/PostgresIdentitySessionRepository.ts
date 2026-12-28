import { deleteHostedAccount } from "./deleteHostedAccount.js";
import type { JsonValue } from "@repo/shared-types";
import type { SqlClient, SqlRow } from "../sql.js";
import type {
  AccountSignIn, ProviderIdentity, IdentityProvider,
  EncryptedOAuthToken,
  GitHubIdentitySessionInput,
  IdentitySessionRecord,
  IdentitySessionRepository,
} from "./types.js";

interface ExistingAccountRow extends SqlRow {
  user_id: string;
}

interface IdRow extends SqlRow {
  id: string;
}

interface AccountRow extends SqlRow {
  id: string;
  user_id: string;
}

interface SessionRow extends SqlRow {
  auth_session_id: string;
  github_link_id?: string;
  user_id: string;
  providers: IdentityProvider[];
  provider_login: string;
  avatar_url: string | null;
  primary_email: string | null;
  display_name: string | null;
  encrypted_access_token_json: unknown;
  scopes_json: unknown;
  created_at_ms: string | number;
  expires_at: string | Date;
}

export class PostgresIdentitySessionRepository implements IdentitySessionRepository {
  constructor(private readonly client: SqlClient) {}

  async createGitHubSession(
    input: GitHubIdentitySessionInput,
  ): Promise<IdentitySessionRecord> {
    return this.signIn({ ...input, provider: "github", grant: input });
  }

  async signIn(input: AccountSignIn): Promise<IdentitySessionRecord> {
    return this.client.transaction(async (tx) => {
      const tentative = await findUserId(tx, input) ?? await insertUser(tx, input);
      const account = await upsertAccount(tx, tentative, input);
      if (account.userId !== tentative) await deleteUserIfUnreferenced(tx, tentative);
      await tx.query("UPDATE users SET last_seen_at = $2 WHERE id = $1", [account.userId, input.now]);
      if (input.provider === "github" && input.grant) {
        await insertOAuthToken(tx, account.userId, account.id, input.grant);
      }
      await insertAuthSession(tx, account.userId, input);
      const record = await new PostgresIdentitySessionRepository(tx).findSessionByHash(input.sessionHash, input.now);
      if (!record) throw new Error("Account session creation failed");
      return record;
    });
  }

  async link(userId: string, identity: ProviderIdentity): Promise<boolean> {
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const params = [userId, identity.provider, identity.providerAccountId];
      // Repository authorization may refresh only an already linked GitHub account.
      if (identity.grant && identity.provider !== "github") return false;
      if (!identity.grant) {
        await tx.query(
          `INSERT INTO accounts (user_id, provider, provider_account_id, provider_login, provider_email, avatar_url)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [...params, identity.login, identity.email, identity.avatarUrl],
        );
      }
      const result = await tx.query<IdRow>(
        "SELECT id FROM accounts WHERE user_id = $1 AND provider = $2 AND provider_account_id = $3",
        params,
      );
      const account = result.rows[0];
      if (!account) return false;
      if (identity.provider === "github" && identity.grant) {
        await tx.query("DELETE FROM oauth_tokens WHERE account_id = $1", [account.id]);
        await insertOAuthToken(tx, userId, account.id, identity.grant);
      }
      return true;
    });
  }

  deleteAccount(userId: string, sessionHash: string) {
    return this.client.transaction(tx => deleteHostedAccount(tx, userId, sessionHash));
  }

  async pendingArtifactCleanup(owner?: string) {
    const result = await this.client.query<{ owner: string; artifactId: string }>(
      `SELECT owner_id AS owner, artifact_id AS "artifactId" FROM account_artifact_cleanup
       WHERE $1::uuid IS NULL OR owner_id = $1 ORDER BY queued_at, owner_id, artifact_id LIMIT 100`,
      [owner ?? null],
    );
    return result.rows;
  }

  async finishArtifactCleanup(owner: string, artifactId: string) {
    await this.client.query("DELETE FROM account_artifact_cleanup WHERE owner_id = $1 AND artifact_id = $2",
      [owner, artifactId]);
  }

  async remove(userId: string, method: IdentityProvider | "repositories"): Promise<boolean> {
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      if (method === "repositories") {
        await tx.query("DELETE FROM oauth_tokens WHERE user_id = $1 AND provider = 'github'", [userId]);
        return true;
      }
      const remaining = await tx.query(
        "SELECT 1 FROM accounts WHERE user_id = $1 AND provider = $2",
        [userId, method === "google" ? "github" : "google"],
      );
      if (!remaining.rowCount) return false;
      await tx.query("DELETE FROM accounts WHERE user_id = $1 AND provider = $2", [userId, method]);
      return true;
    });
  }

  async createDesktopSession(input: {
    sourceSessionHash: string;
    approvedUserId: string;
    sessionHash: string;
    sessionExpiresAt: string;
    approvalExpiresAt: string;
  }): Promise<boolean> {
    const result = await this.client.query(
      `
        WITH locked_source AS MATERIALIZED (
          SELECT user_id, expires_at
          FROM auth_sessions
          WHERE session_hash = $1 AND user_id = $5 AND revoked_at IS NULL
          FOR SHARE
        ), approval AS MATERIALIZED (
          -- A source session or its approval can expire while waiting for the lock.
          SELECT user_id, expires_at, clock_timestamp() AS checked_at
          FROM locked_source
        )
        INSERT INTO auth_sessions (user_id, session_hash, expires_at, created_at, last_seen_at)
        SELECT user_id, $2, LEAST($3::timestamptz, expires_at), checked_at, checked_at
        FROM approval
        WHERE expires_at > checked_at
          AND $3::timestamptz > checked_at
          AND $4::timestamptz > checked_at
        ON CONFLICT (session_hash) DO NOTHING
      `,
      [
        input.sourceSessionHash,
        input.sessionHash,
        input.sessionExpiresAt,
        input.approvalExpiresAt,
        input.approvedUserId,
      ],
    );
    return result.rowCount === 1;
  }

  async findSessionByHash(
    sessionHash: string,
    now: string,
  ): Promise<IdentitySessionRecord | null> {
    const result = await this.client.query<SessionRow>(
      FIND_ACTIVE_SESSION_SQL,
      [sessionHash, now],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    await this.client.query(
      "UPDATE auth_sessions SET last_seen_at = $2 WHERE session_hash = $1",
      [sessionHash, now],
    );

    return mapSessionRow(row);
  }

  async findLatestGitHubSessionByUserId(
    userId: string,
    now: string,
    options?: { readonly readOnly: boolean },
  ) {
    const result = await this.client.query<SessionRow & { github_token_expires_at: string | Date | null }>(
      FIND_LATEST_ACTIVE_GITHUB_SESSION_SQL,
      [userId, now],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    if (!options?.readOnly) {
      await this.client.query(
        "UPDATE auth_sessions SET last_seen_at = $2 WHERE id = $1",
        [row.auth_session_id, now],
      );
    }

    return { ...mapSessionRow(row), githubLinkId: row.github_link_id,
      githubTokenExpiresAt: row.github_token_expires_at === null ? null : toIsoString(row.github_token_expires_at) };
  }

  async hasCloudInvitation(userId: string, logins: string[]): Promise<boolean> {
    // Only a provider-verified GitHub binding can claim an invitation. A
    // rename, unlink or subsequent reuse of the name cannot move it.
    const claim = await this.client.query(
      `INSERT INTO cloud_invitations (login, github_subject, user_id)
       SELECT lower(provider_login), provider_account_id, user_id FROM accounts
       WHERE provider = 'github' AND user_id = $1 AND lower(provider_login) = ANY($2::text[])
       ON CONFLICT DO NOTHING`,
      [userId, logins],
    );
    if (claim.rowCount) return true;
    const grant = await this.client.query(
      "SELECT 1 FROM cloud_invitations WHERE user_id = $1 AND login = ANY($2::text[])",
      [userId, logins],
    );
    return grant.rowCount > 0;
  }

  async revokeSession(sessionHash: string, now: string): Promise<void> {
    await this.client.query(
      `
        UPDATE auth_sessions
        SET revoked_at = $2
        WHERE session_hash = $1
          AND revoked_at IS NULL
      `,
      [sessionHash, now],
    );
  }
}

async function findUserId(
  client: SqlClient,
  input: ProviderIdentity,
): Promise<string | null> {
  const result = await client.query<ExistingAccountRow>(
    `
      SELECT user_id
      FROM accounts
      WHERE provider = $2
        AND provider_account_id = $1
      LIMIT 1
    `,
    [input.providerAccountId, input.provider],
  );
  return result.rows[0]?.user_id ?? null;
}

async function insertUser(
  client: SqlClient,
  input: AccountSignIn,
): Promise<string> {
  const result = await client.query<IdRow>(
    `
      INSERT INTO users (
        display_name,
        avatar_url,
        primary_email,
        last_seen_at,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $4, $4)
      RETURNING id
    `,
    [input.displayName, input.avatarUrl, input.email, input.now],
  );
  return readReturnedId(result.rows[0], "users");
}

async function upsertAccount(
  client: SqlClient,
  userId: string,
  input: AccountSignIn,
): Promise<{ id: string; userId: string }> {
  const result = await client.query<AccountRow>(
    `
      INSERT INTO accounts (
        user_id,
        provider,
        provider_account_id,
        provider_login,
        provider_email,
        avatar_url,
        created_at,
        updated_at
      )
      VALUES ($1, $7, $2, $3, $4, $5, $6, $6)
      ON CONFLICT (provider, provider_account_id)
      DO UPDATE SET
        provider_login = EXCLUDED.provider_login,
        provider_email = EXCLUDED.provider_email,
        avatar_url = EXCLUDED.avatar_url,
        updated_at = EXCLUDED.updated_at
      RETURNING accounts.id AS id, accounts.user_id AS user_id
    `,
    [
      userId,
      input.providerAccountId,
      input.login,
      input.email,
      input.avatarUrl,
      input.now,
      input.provider,
    ],
  );
  const row = result.rows[0];
  if (!row?.id || !row.user_id) {
    throw new Error("accounts upsert returned no id or user_id");
  }
  return { id: row.id, userId: row.user_id };
}

async function deleteUserIfUnreferenced(
  client: SqlClient,
  userId: string,
): Promise<void> {
  await client.query(
    `
      DELETE FROM users
      WHERE id = $1
        AND NOT EXISTS (
          SELECT 1 FROM accounts WHERE accounts.user_id = users.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM auth_sessions WHERE auth_sessions.user_id = users.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM oauth_tokens WHERE oauth_tokens.user_id = users.id
        )
    `,
    [userId],
  );
}

async function insertOAuthToken(
  client: SqlClient,
  userId: string,
  accountId: string,
  input: NonNullable<ProviderIdentity["grant"]>,
): Promise<void> {
  await client.query(
    `
      INSERT INTO oauth_tokens (
        user_id,
        account_id,
        provider,
        encrypted_access_token_json,
        token_fingerprint,
        scopes_json,
        expires_at,
        created_at,
        updated_at
      )
      VALUES ($1, $2, 'github', $3::jsonb, $4, $5::jsonb, $6, now(), now())
    `,
    [
      userId,
      accountId,
      JSON.stringify(input.encryptedAccessToken),
      input.tokenFingerprint,
      JSON.stringify(input.scopes),
      input.tokenExpiresAt ?? null,
    ],
  );
}

async function insertAuthSession(
  client: SqlClient,
  userId: string,
  input: AccountSignIn,
): Promise<string> {
  const result = await client.query<IdRow>(
    `
      INSERT INTO auth_sessions (
        user_id,
        session_hash,
        expires_at,
        created_at,
        last_seen_at
      )
      VALUES ($1, $2, $3, $4, $4)
      RETURNING id
    `,
    [userId, input.sessionHash, input.sessionExpiresAt, input.now],
  );
  return readReturnedId(result.rows[0], "auth_sessions");
}

function readReturnedId(row: IdRow | undefined, tableName: string): string {
  if (!row?.id) {
    throw new Error(`${tableName} insert returned no id`);
  }
  return row.id;
}

function mapSessionRow(row: SessionRow): IdentitySessionRecord {
  return {
    authSessionId: row.auth_session_id,
    userId: row.user_id,
    login: row.provider_login,
    providers: row.providers,
    avatar: row.avatar_url ?? "",
    email: row.primary_email,
    name: row.display_name,
    githubScopes: readScopes(row.scopes_json),
    encryptedToken: row.encrypted_access_token_json == null ? undefined : readEncryptedToken(row.encrypted_access_token_json),
    createdAt: Number(row.created_at_ms),
    expiresAt: toIsoString(row.expires_at),
  };
}

function readEncryptedToken(value: unknown): EncryptedOAuthToken {
  const parsed = parseJsonColumn(value, "encrypted OAuth token payload");
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid encrypted OAuth token payload");
  }

  const record = parsed as Record<string, unknown>;
  if (
    typeof record.ciphertext !== "string" ||
    typeof record.iv !== "string" ||
    typeof record.tag !== "string"
  ) {
    throw new Error("Invalid encrypted OAuth token payload");
  }

  return {
    ciphertext: record.ciphertext,
    iv: record.iv,
    tag: record.tag,
  };
}

function readScopes(value: unknown): string[] {
  const parsed = parseJsonColumn(value, "OAuth scopes payload");
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((entry): entry is string => typeof entry === "string");
}

function parseJsonColumn(value: unknown, label: string): unknown {
  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label}: ${message}`);
  }
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

const SESSION_SELECT_COLUMNS = `
    auth_sessions.id AS auth_session_id,
    users.id AS user_id,
    COALESCE(accounts.provider_login, google.provider_login) AS provider_login,
    ARRAY(SELECT provider FROM accounts AS linked WHERE linked.user_id = users.id
          AND provider IN ('github', 'google') ORDER BY provider) AS providers,
    users.avatar_url,
    CASE
      WHEN google.id IS NULL THEN accounts.provider_email
      WHEN accounts.id IS NULL THEN google.provider_email
      ELSE COALESCE(users.primary_email, accounts.provider_email, google.provider_email)
    END AS primary_email,
    users.display_name,
    oauth_tokens.encrypted_access_token_json,
    oauth_tokens.scopes_json,
    EXTRACT(EPOCH FROM auth_sessions.created_at) * 1000 AS created_at_ms,
    auth_sessions.expires_at
`;

const GITHUB_ACCOUNT_AND_TOKEN_JOIN_SQL = `
  LEFT JOIN accounts google ON google.user_id = users.id AND google.provider = 'google'
  LEFT JOIN accounts
    ON accounts.user_id = users.id
    AND accounts.provider = 'github'
  LEFT JOIN LATERAL (
    SELECT encrypted_access_token_json, scopes_json, expires_at
    FROM oauth_tokens
    WHERE oauth_tokens.account_id = accounts.id
      AND oauth_tokens.provider = 'github'
      AND (oauth_tokens.expires_at IS NULL OR oauth_tokens.expires_at > $2)
      AND oauth_tokens.scopes_json ?| ARRAY['repo', 'public_repo']
    ORDER BY oauth_tokens.created_at DESC
    LIMIT 1
  ) oauth_tokens ON true
`;

const FIND_ACTIVE_SESSION_SQL = `
  SELECT
${SESSION_SELECT_COLUMNS}
  FROM auth_sessions
  INNER JOIN users
    ON users.id = auth_sessions.user_id
${GITHUB_ACCOUNT_AND_TOKEN_JOIN_SQL}
  WHERE auth_sessions.session_hash = $1
    AND auth_sessions.revoked_at IS NULL
    AND auth_sessions.expires_at > $2
  LIMIT 1
`;

const FIND_LATEST_ACTIVE_GITHUB_SESSION_SQL = `
  SELECT accounts.id AS github_link_id, oauth_tokens.expires_at AS github_token_expires_at,
${SESSION_SELECT_COLUMNS}
  FROM auth_sessions
  INNER JOIN users
    ON users.id = auth_sessions.user_id
${GITHUB_ACCOUNT_AND_TOKEN_JOIN_SQL}
  WHERE oauth_tokens.encrypted_access_token_json IS NOT NULL AND auth_sessions.user_id = $1
    AND auth_sessions.revoked_at IS NULL
    AND auth_sessions.expires_at > $2
  ORDER BY auth_sessions.last_seen_at DESC, auth_sessions.created_at DESC
  LIMIT 1
`;
