/**
 * AuthController
 *
 * Handles GitHub OAuth authentication flow
 * Part of the Control Plane (Brain) - manages identity and tokens
 * Follows Single Responsibility: Only handles OAuth flow
 */

import { Env } from "../types/ai";
import {
  exchangeCodeForToken,
  verifyState,
  fetchGitHubUser,
  encryptToken,
  type OAuthConfig,
} from "@legioncode/github-bridge";
import {
  createExpiredSessionCookie,
  createGitHubOAuthSession,
  createSessionCookie,
  getAuthenticatedUserSession,
  isSessionStoreUnavailableError,
  revokeAuthenticatedSession,
} from "../services/AuthService";
import { parseGitHubScopeList } from "../services/github/GitHubScopeMatrix";
import {
  readCommitIdentityStateForUser,
  resolveGitHubProfileIdentityFromOAuth,
} from "../services/git/GitCommitIdentityService";
import { errorResponse, jsonResponse } from "../http/response";
import { getCorsHeaders } from "../lib/cors";
import {
  getPrivateAlphaWaitlistUrl,
  hasPrivateAlphaAccess,
} from "../services/auth/PrivateAlphaAccessPolicy";
import {
  GITHUB_OAUTH_TTL_SECONDS,
  githubOAuthCodeChallenge,
  githubOAuthVerifierCookie,
  readGitHubOAuthVerifier,
} from "../services/auth/GitHubOAuthBrowserBinding";
import { desktopBrowserFailureCallback, hasValidDesktopBrowserRequest } from "../services/auth/DesktopBrowserHandoff";
import {
  desktopBrowserConfirmationUrl,
  desktopBrowserRedirect,
  readDesktopBrowserBinding,
  renderDesktopBrowserError,
} from "../services/auth/DesktopBrowserPage";
import {
  beginGitHubOAuth,
  type GitHubOAuthLoginState,
} from "../services/auth/GitHubOAuthLogin";

export class AuthController {
  /**
   * Initiate GitHub OAuth flow
   * GET /auth/github/login
   */
  static async handleLogin(request: Request, env: Env): Promise<Response> {
    return await beginGitHubOAuth(request, env);
  }

  /**
   * Handle GitHub OAuth callback
   * GET /auth/github/callback?code=xxx&state=xxx
   */
  static async handleCallback(request: Request, env: Env): Promise<Response> {
    try {
      console.log("[auth/callback] OAuth callback received");

      const url = new URL(request.url);
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const verifier = readGitHubOAuthVerifier(request);
      const oauthError = url.searchParams.get("error");

      if ((!code && !oauthError) || !state) {
        return errorResponse(
          request,
          env,
          "Missing code or state parameter",
          400,
        );
      }
      if (!verifier || !/^[a-f0-9]{64}$/u.test(state)) {
        return errorResponse(request, env, "Invalid or expired session", 400);
      }

      // Verify state to prevent CSRF
      const sessionData = await env.SESSIONS.get(`oauth_state:${state}`);
      if (!sessionData) {
        console.error("[auth/callback] state not found in KV store");
        return errorResponse(request, env, "Invalid or expired session", 400);
      }

      let session: GitHubOAuthLoginState;
      try {
        session = JSON.parse(sessionData) as GitHubOAuthLoginState;
      } catch {
        console.warn("[auth/callback] corrupted OAuth state in KV store");
        return errorResponse(request, env, "Invalid or expired session", 400);
      }

      if (
        !session ||
        typeof session.state !== "string" ||
        typeof session.codeChallenge !== "string" ||
        !Number.isFinite(session.createdAt) ||
        !verifyState(state, session.state) ||
        !verifyState(await githubOAuthCodeChallenge(verifier), session.codeChallenge)
      ) {
        return errorResponse(request, env, "Invalid or expired session", 400);
      }
      // Check session expiration
      if (Date.now() - session.createdAt > GITHUB_OAUTH_TTL_SECONDS * 1000) {
        await env.SESSIONS.delete(`oauth_state:${state}`);
        return errorResponse(request, env, "Session expired", 400);
      }

      const desktopRequestId = session.desktopRequestId;
      const binding = desktopRequestId === undefined ? null : readDesktopBrowserBinding(request);
      if (desktopRequestId !== undefined && (
        typeof desktopRequestId !== "string" || !binding ||
        !await hasValidDesktopBrowserRequest(env, desktopRequestId, binding)
      )) {
        return renderDesktopBrowserError(400);
      }

      await env.SESSIONS.delete(`oauth_state:${state}`);

      if (oauthError || !code) {
        console.warn("[auth/callback] GitHub OAuth declined or failed");
        const callback = desktopRequestId && binding
          ? await desktopBrowserFailureCallback(
            env, desktopRequestId, binding,
            oauthError === "access_denied" ? "access_denied" : "sign_in_failed",
          )
          : null;
        const response = callback
          ? desktopBrowserRedirect(callback.toString())
          : errorResponse(request, env, "GitHub authentication failed", 400);
        response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
        return response;
      }

      // Check required environment variables
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        console.error("[auth/callback] missing GitHub OAuth credentials");
        return errorResponse(
          request,
          env,
          "Server configuration error: Missing GitHub credentials",
          500,
        );
      }

      // Exchange code for token
      const config: OAuthConfig = {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
        redirectUri: env.GITHUB_REDIRECT_URI,
      };

      console.log("[auth/callback] exchanging code for token");
      const tokenResponse = await exchangeCodeForToken(code, config, verifier);
      console.log("[auth/callback] token received");
      const grantedScopes = parseGitHubScopeList(
        (tokenResponse as { scope?: unknown }).scope,
      );

      // Fetch user details
      console.log("[auth/callback] fetching user details");
      const user = await fetchGitHubUser(tokenResponse.access_token);
      if (!hasPrivateAlphaAccess(user.login, env, { requestUrl: request.url })) {
        console.warn("[auth/callback] private-alpha access denied");
        if (desktopRequestId !== undefined) {
          const response = renderDesktopBrowserError(403);
          response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
          return response;
        }
        return new Response(null, {
          status: 302,
          headers: {
            Location: getPrivateAlphaWaitlistUrl(env),
            "Set-Cookie": githubOAuthVerifierCookie(""),
            ...getCorsHeaders(request, env),
          },
        });
      }
      const commitIdentityDefaults =
        await resolveGitHubProfileIdentityFromOAuth(
          tokenResponse.access_token,
          user,
        );

      // Encrypt token before storing
      const encryptedToken = await encryptToken(
        tokenResponse.access_token,
        env.GITHUB_TOKEN_ENCRYPTION_KEY,
      );

      const createdSession = await createGitHubOAuthSession(env, {
        providerAccountId: user.id.toString(),
        login: user.login,
        avatarUrl: user.avatar_url,
        email: commitIdentityDefaults.authorEmail,
        displayName: commitIdentityDefaults.authorName,
        accessToken: tokenResponse.access_token,
        encryptedToken,
        scopes: grantedScopes ?? [],
        tokenExpiresInSeconds: tokenResponse.expires_in ?? null,
      });

      const frontendUrl = env.FRONTEND_URL || "http://localhost:5174/agents/";
      const headers = new Headers({
        ...getCorsHeaders(request, env),
        "Cache-Control": "no-store",
        Location: desktopRequestId === undefined
          ? new URL(frontendUrl).toString()
          : desktopBrowserConfirmationUrl(desktopRequestId),
        "Referrer-Policy": "no-referrer",
      });
      headers.append("Set-Cookie", createSessionCookie(createdSession.sessionToken));
      headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
      return new Response(null, { status: 302, headers });
    } catch {
      console.error("[auth/callback] GitHub sign-in failed");
      return errorResponse(request, env, "Authentication failed", 500);
    }
  }

  /**
   * Get current user session
   * GET /auth/session
   */
  static async handleGetSession(request: Request, env: Env): Promise<Response> {
    try {
      const authenticatedSession = await getAuthenticatedUserSession(
        request,
        env,
      );
      if (!authenticatedSession) {
        return jsonResponse(request, env, { authenticated: false });
      }

      const commitIdentity = await readCommitIdentityStateForUser(
        env,
        authenticatedSession,
      );
      const { session } = authenticatedSession;

      return jsonResponse(request, env, {
        authenticated: true,
        user: {
          id: session.userId,
          login: session.login,
          avatar: session.avatar,
          email: session.email,
          name: session.name ?? null,
          githubScopes: session.githubScopes ?? [],
          commitIdentity,
        },
      });
    } catch (error) {
      console.error("[auth/session] error:", error);
      if (isSessionStoreUnavailableError(error)) {
        return errorResponse(
          request,
          env,
          "Session store is temporarily unavailable. Please retry.",
          503,
        );
      }
      return errorResponse(request, env, "Failed to get session", 500);
    }
  }

  /**
   * Logout user
   * POST /auth/logout
   */
  static async handleLogout(request: Request, env: Env): Promise<Response> {
    try {
      await revokeAuthenticatedSession(request, env);

      return jsonResponse(
        request,
        env,
        { success: true },
        {
          status: 200,
          customHeaders: {
            "Set-Cookie": createExpiredSessionCookie(),
          },
        },
      );
    } catch (error) {
      console.error("[auth/logout] error:", error);
      return errorResponse(request, env, "Logout failed", 500);
    }
  }
}
