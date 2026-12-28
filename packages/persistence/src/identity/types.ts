export interface EncryptedOAuthToken {
  ciphertext: string;
  iv: string;
  tag: string;
}

export type IdentityProvider = "github" | "google";
export interface ProviderIdentity {
  provider: IdentityProvider;
  providerAccountId: string;
  login: string;
  avatarUrl: string;
  email: string | null;
  displayName: string | null;
  grant?: {
    encryptedAccessToken: EncryptedOAuthToken;
    tokenFingerprint: string;
    scopes: string[];
    tokenExpiresAt?: string | null;
  };
}

export interface AccountSignIn extends ProviderIdentity {
  sessionHash: string;
  sessionExpiresAt: string;
  now: string;
}

export interface GitHubIdentitySessionInput extends Omit<ProviderIdentity, "provider" | "grant"> {
  encryptedAccessToken: EncryptedOAuthToken;
  tokenFingerprint: string;
  scopes: string[];
  tokenExpiresAt?: string | null;
  sessionHash: string;
  sessionExpiresAt: string;
  now: string;
}

export interface IdentitySessionRecord {
  authSessionId: string;
  userId: string;
  login: string;
  avatar: string;
  email: string | null;
  name: string | null;
  githubScopes: string[];
  encryptedToken?: EncryptedOAuthToken;
  providers?: IdentityProvider[];
  createdAt: number;
  expiresAt: string;
  workspaceId?: string;
  defaultWorkspaceId?: string;
  workspaceIds?: string[];
}

export interface IdentitySessionRepository {
  deleteAccount?(userId: string, sessionHash: string): Promise<"deleted" | "active" | "changed">;
  pendingArtifactCleanup?(owner?: string): Promise<{ owner: string; artifactId: string }[]>;
  finishArtifactCleanup?(owner: string, artifactId: string): Promise<void>;
  signIn?(input: AccountSignIn): Promise<IdentitySessionRecord>;
  link?(userId: string, identity: ProviderIdentity): Promise<boolean>;
  remove?(userId: string, method: IdentityProvider | "repositories"): Promise<boolean>;
  createGitHubSession(
    input: GitHubIdentitySessionInput,
  ): Promise<IdentitySessionRecord>;
  findSessionByHash(
    sessionHash: string,
    now: string,
  ): Promise<IdentitySessionRecord | null>;
  findLatestGitHubSessionByUserId(
    userId: string,
    now: string,
    options?: { readonly readOnly: boolean },
  ): Promise<(IdentitySessionRecord & { readonly githubLinkId?: string; readonly githubTokenExpiresAt?: string | null }) | null>;
  hasCloudInvitation?(userId: string, logins: string[]): Promise<boolean>;
  revokeSession(sessionHash: string, now: string): Promise<void>;
}
