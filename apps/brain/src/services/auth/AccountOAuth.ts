import { z } from "zod";
import type { IdentityProvider, ProviderIdentity } from "@repo/persistence";
import { hashSessionToken } from "../AuthService";
import { parseGitHubScopeList } from "../github/GitHubScopeMatrix";
import { encryptToken, exchangeCodeForToken, fetchGitHubUser, generateAuthUrl, generateState, GitHubAPIClient } from "@legioncode/github-bridge";
import { errorResponse } from "../../http/response";
import { getCorsHeaders } from "../../lib/cors";
import type { Env } from "../../types/ai";
import {
  GITHUB_OAUTH_TTL_SECONDS,
  githubOAuthCodeChallenge,
  githubOAuthVerifierCookie,
} from "./GitHubOAuthBrowserBinding";

export interface OAuthLoginState {
  provider: IdentityProvider;
  intent: "login" | "link" | "reauthorize" | "web-repositories";
  owner?: string;
  state: string;
  createdAt: number;
  codeChallenge: string;
  desktopRequestId?: string;
  restoreOnly?: boolean;
}

function requestsRepositories(intent: OAuthLoginState["intent"]) {
  return intent === "web-repositories" || intent === "reauthorize";
}

export function isOAuthConfigured(env: Env, provider: IdentityProvider): boolean {
  return provider === "google"
    ? Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI)
    : Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_REDIRECT_URI);
}

export async function beginOAuth(
  request: Request,
  env: Env,
  options: Partial<Pick<OAuthLoginState, "desktopRequestId" | "provider" | "intent" | "owner" | "restoreOnly">> & { selectAccount?: boolean } = {},
): Promise<Response> {
  try {
    const { provider = "github", intent = "login", owner } = options;
    const google = provider === "google";
    if (options.restoreOnly && (google || !requestsRepositories(intent) || !owner)) {
      return errorResponse(request, env, "Invalid repository recovery request", 400);
    }
    if (!isOAuthConfigured(env, provider)) {
      if (options.desktopRequestId) throw new Error("Provider unavailable");
      return errorResponse(request, env, "This sign-in method is unavailable. Go back and try again.", 503);
    }

    const state = generateState();
    const verifier = generateState();
    const codeChallenge = await githubOAuthCodeChallenge(verifier);
    const session: OAuthLoginState = {
      provider, intent, owner, state,
      createdAt: Date.now(),
      codeChallenge,
      desktopRequestId: options.desktopRequestId, restoreOnly: options.restoreOnly,
    };

    await env.SESSIONS.put(`oauth_state:${state}`, JSON.stringify(session), {
      expirationTtl: GITHUB_OAUTH_TTL_SECONDS,
    });

    const authUrl = google ? new URL("https://accounts.google.com/o/oauth2/v2/auth") : new URL(generateAuthUrl({
      scopes: requestsRepositories(intent) ? ["read:user", "user:email", "repo"] : ["read:user", "user:email"],
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      redirectUri: env.GITHUB_REDIRECT_URI,
    }, state, codeChallenge));
    if (google) {
      authUrl.search = new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: env.GOOGLE_REDIRECT_URI!,
        response_type: "code", scope: "openid email profile", state,
        code_challenge: codeChallenge, code_challenge_method: "S256", prompt: "select_account",
      }).toString();
    }
    // Omitting scope reuses only the scopes already approved for this OAuth app.
    // An empty scope value is not equivalent. Never retry with a broader request.
    if (options.restoreOnly) {
      authUrl.searchParams.delete("scope");
      authUrl.searchParams.set("allow_signup", "false");
    }
    if (!google && options.selectAccount) authUrl.searchParams.set("prompt", "select_account");

    return new Response(null, {
      status: options.desktopRequestId || request.method === "POST" ? 303 : 302,
      headers: {
        ...getCorsHeaders(request, env),
        "Cache-Control": "no-store",
        Location: authUrl.toString(),
        "Referrer-Policy": "no-referrer",
        "Set-Cookie": githubOAuthVerifierCookie(verifier),
      },
    });
  } catch {
    console.error("[auth/login] failed to initiate OAuth");
    return errorResponse(request, env, "Failed to initiate authentication", 500);
  }
}

export async function proveIdentity(
  env: Env, session: OAuthLoginState, code: string, verifier: string,
): Promise<ProviderIdentity> {
  if (session.provider === "google") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) throw new Error("Google unavailable");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: env.GOOGLE_REDIRECT_URI, grant_type: "authorization_code", code, code_verifier: verifier,
      }),
    });
    if (!response.ok) throw new Error("Google exchange failed");
    const token = z.object({ access_token: z.string().min(1) }).parse(await response.json());
    const profile = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + token.access_token },
    });
    if (!profile.ok) throw new Error("Google profile unavailable");
    const user = z.object({
      sub: z.string().min(1), name: z.string().optional(), picture: z.string().optional(),
      email: z.string().email().optional(), email_verified: z.boolean().optional(),
    }).parse(await profile.json());
    const email = user.email_verified ? user.email ?? null : null;
    return { provider: "google", providerAccountId: user.sub, email, login: email || user.name || "Google",
      displayName: user.name ?? null, avatarUrl: user.picture ?? "" };
  }

  const token = await exchangeCodeForToken(code, {
    clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET, redirectUri: env.GITHUB_REDIRECT_URI,
  }, verifier);
  const scopes = parseGitHubScopeList(token.scope) ?? [];
  const user = await fetchGitHubUser(token.access_token);
  const email = scopes.includes("user:email") || scopes.includes("user")
    ? await primaryGitHubEmail(token.access_token)
    : user.email;
  const identity: ProviderIdentity = {
    provider: "github", providerAccountId: String(user.id), login: user.login,
    avatarUrl: user.avatar_url, email, displayName: user.name,
  };
  if (requestsRepositories(session.intent)) {
    if (!scopes.some(scope => scope === "repo" || scope === "public_repo")) throw new Error("Repository permission declined");
    identity.grant = {
      encryptedAccessToken: await encryptToken(token.access_token, env.GITHUB_TOKEN_ENCRYPTION_KEY),
      tokenFingerprint: await hashSessionToken(token.access_token), scopes,
      tokenExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
    };
  }
  return identity;
}

// GitHub's profile can omit private addresses. Email is optional profile
// metadata and must never determine which account owns this identity.
async function primaryGitHubEmail(accessToken: string): Promise<string | null> {
  try {
    const emails = await new GitHubAPIClient(accessToken).listEmails(AbortSignal.timeout(5000));
    const primary = z.object({ primary: z.literal(true), verified: z.literal(true), email: z.string().email() });
    for (const entry of emails) {
      const parsed = primary.safeParse(entry);
      if (parsed.success) return parsed.data.email;
    }
  } catch {
    console.warn("[auth/github] Primary email lookup unavailable");
  }
  return null;
}
