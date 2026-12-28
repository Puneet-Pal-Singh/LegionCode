import type {
  AccountSignIn, IdentityProvider, ProviderIdentity,
  GitHubIdentitySessionInput,
  IdentitySessionRecord,
  IdentitySessionRepository,
} from "./types.js";

type LinkedIdentity = ProviderIdentity & { linkId: string };

interface StoredSession {
  sessionHash: string;
  record: IdentitySessionRecord;
  revokedAt: string | null;
}

export class MemoryIdentitySessionRepository implements IdentitySessionRepository {
  private readonly users = new Map<string, Map<IdentityProvider, LinkedIdentity>>();
  private readonly sessions = new Map<string, StoredSession>();

  private owner(identity: ProviderIdentity) {
    for (const [id, providers] of this.users) {
      if (providers.get(identity.provider)?.providerAccountId === identity.providerAccountId) return id;
    }
    return undefined;
  }

  async createGitHubSession(input: GitHubIdentitySessionInput) {
    return this.signIn({ ...input, provider: "github", grant: input });
  }

  async signIn(input: AccountSignIn) {
    const userId = this.owner(input) ?? crypto.randomUUID();
    const providers = this.users.get(userId) ?? new Map<IdentityProvider, LinkedIdentity>();
    const existing = providers.get(input.provider);
    providers.set(input.provider, {
      ...input, linkId: existing?.linkId ?? crypto.randomUUID(), grant: input.grant ?? existing?.grant,
    });
    this.users.set(userId, providers);
    const record: IdentitySessionRecord = {
      authSessionId: crypto.randomUUID(), userId, login: input.login, avatar: input.avatarUrl,
      email: input.email, name: input.displayName, githubScopes: [],
      createdAt: Date.parse(input.now), expiresAt: input.sessionExpiresAt,
    };
    this.sessions.set(input.sessionHash, { sessionHash: input.sessionHash, record, revokedAt: null });
    return this.hydrate(record, input.now);
  }

  async link(userId: string, identity: ProviderIdentity) {
    const providers = this.users.get(userId);
    const owner = this.owner(identity);
    if (identity.grant && (identity.provider !== "github" || owner !== userId)) return false;
    if (!providers || (owner && owner !== userId) || (!owner && providers.has(identity.provider))) return false;
    const existing = providers.get(identity.provider);
    providers.set(identity.provider, {
      ...identity, linkId: existing?.linkId ?? crypto.randomUUID(), grant: identity.grant ?? existing?.grant,
    });
    return true;
  }

  async deleteAccount(userId: string, sessionHash: string) {
    const session = this.sessions.get(sessionHash);
    if (!isActiveSession(session, new Date().toISOString()) || session.record.userId !== userId) {
      return "changed" as const;
    }
    this.users.delete(userId);
    for (const [key, entry] of this.sessions) {
      if (entry.record.userId === userId) this.sessions.delete(key);
    }
    for (const [login, owner] of this.invitations) {
      if (owner === userId) this.invitations.set(login, "");
    }
    return "deleted" as const;
  }

  async remove(userId: string, method: IdentityProvider | "repositories") {
    const providers = this.users.get(userId);
    if (!providers) return false;
    if (method === "repositories") {
      const github = providers.get("github");
      if (github) delete github.grant;
      return true;
    }
    if (providers.size === 1 && providers.has(method)) return false;
    providers.delete(method);
    return true;
  }

  private hydrate(record: IdentitySessionRecord, now: string): IdentitySessionRecord {
    const providers = this.users.get(record.userId);
    const profile = providers?.get("github") ?? providers?.get("google");
    const grant = providers?.get("github")?.grant;
    const active = grant && (!grant.tokenExpiresAt || grant.tokenExpiresAt > now) ? grant : undefined;
    const email = providers?.size === 1 ? profile?.email ?? null
      : record.email ?? profile?.email ?? providers?.get("google")?.email ?? null;
    return { ...record, email, login: profile?.login ?? record.login, providers: [...(providers?.keys() ?? [])],
      githubScopes: active?.scopes ?? [], encryptedToken: active?.encryptedAccessToken };
  }

  async findSessionByHash(
    sessionHash: string,
    now: string,
  ): Promise<IdentitySessionRecord | null> {
    const session = this.sessions.get(sessionHash);
    if (!isActiveSession(session, now)) {
      return null;
    }

    return this.hydrate(session.record, now);
  }

  async findLatestGitHubSessionByUserId(
    userId: string,
    now: string,
  ) {
    const sessions = Array.from(this.sessions.values())
      .filter(
        (session): session is StoredSession =>
          session.record.userId === userId && isActiveSession(session, now),
      )
      .sort((left, right) => right.record.createdAt - left.record.createdAt);

    const record = sessions[0] && this.hydrate(sessions[0].record, now);
    const github = this.users.get(userId)?.get("github");
    return record?.encryptedToken
      ? { ...record, githubLinkId: github?.linkId, githubTokenExpiresAt: github?.grant?.tokenExpiresAt ?? null }
      : null;
  }

  private readonly invitations = new Map<string, string>();

  async hasCloudInvitation(userId: string, logins: string[]): Promise<boolean> {
    const login = this.users.get(userId)?.get("github")?.login.toLowerCase();
    if (login && logins.includes(login) && !this.invitations.has(login)) {
      this.invitations.set(login, userId);
    }
    return logins.some((name) => this.invitations.get(name) === userId);
  }

  async revokeSession(sessionHash: string, now: string): Promise<void> {
    const session = this.sessions.get(sessionHash);
    if (session) {
      session.revokedAt = now;
    }
  }
}

function isActiveSession(
  session: StoredSession | undefined,
  now: string,
): session is StoredSession {
  if (!session || session.revokedAt) {
    return false;
  }

  return new Date(session.record.expiresAt).getTime() > new Date(now).getTime();
}
