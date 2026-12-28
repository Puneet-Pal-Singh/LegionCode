import { z } from "zod";
import { verifyState } from "@legioncode/github-bridge";
import { readPendingLink, savePendingLink } from "../services/auth/PendingAccountLink";
import type { Env } from "../types/ai";
import {
  changeIdentity, deleteAuthenticatedAccount, createExpiredSessionCookie, createSessionCookie, getAuthenticatedUserSession,
  isSessionStoreUnavailableError, revokeAuthenticatedSession, signIn,
} from "../services/AuthService";
import { errorResponse, jsonResponse } from "../http/response";
import { cleanDeletedAccounts } from "../services/edit-artifacts/AccountArtifactCleanup";
import { getCorsHeaders } from "../lib/cors";
import { getPrivateAlphaWaitlistUrl } from "../services/auth/PrivateAlphaAccessPolicy";
import {
  GITHUB_OAUTH_TTL_SECONDS, githubOAuthCodeChallenge, githubOAuthVerifierCookie, readGitHubOAuthVerifier,
} from "../services/auth/GitHubOAuthBrowserBinding";
import { desktopBrowserFailureCallback, hasValidDesktopBrowserRequest } from "../services/auth/DesktopBrowserHandoff";
import {
  desktopBrowserConfirmationUrl, desktopBrowserHeaders, desktopBrowserRedirect, escapeHtml, renderPage,
  readDesktopBrowserBinding, renderDesktopBrowserError,
} from "../services/auth/DesktopBrowserPage";
import { beginOAuth, proveIdentity, type OAuthLoginState } from "../services/auth/AccountOAuth";

function frontendUrl(env: Env) {
  return new URL(env.FRONTEND_URL || "http://localhost:5174/agents/");
}

function frontend(env: Env, error?: string, access?: "connected") {
  const url = frontendUrl(env);
  if (access) url.searchParams.set("repositoryAccess", access);
  if (error) url.searchParams.set("accountError", error);
  return desktopBrowserRedirect(url.href);
}

export class AuthController {
  static async handleLogin(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const provider = url.pathname.includes("/google/") ? "google" : "github";
    const intent = url.pathname.endsWith("/link") ? "link" : "login";
    const auth = intent === "login" ? null : await getAuthenticatedUserSession(request, env);
    if (intent !== "login" && !auth) return frontend(env, "expired");
    const response = await beginOAuth(request, env, { provider, intent, owner: auth?.userId, selectAccount: true });
    return response.ok || response.status === 302 ? response : frontend(env, "unavailable");
  }

  static async startRepositoryAccess(request: Request, env: Env) {
    if (request.headers.get("Origin") !== frontendUrl(env).origin ||
        request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return errorResponse(request, env, "Invalid request", 403);
    }
    const data = await request.formData();
    const auth = await getAuthenticatedUserSession(request, env);
    if (!auth || auth.userId !== data.get("owner") || !auth.session.providers?.includes("github")) {
      return frontend(env, "expired");
    }
    const response = await beginOAuth(request, env, {
      provider: "github", intent: "web-repositories", owner: auth.userId,
      restoreOnly: new URL(request.url).pathname === "/auth/github/restore",
      selectAccount: data.get("selectAccount") === "true",
    });
    return response.status === 303 ? response : frontend(env, "unavailable");
  }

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

      let session: OAuthLoginState;
      try {
        session = JSON.parse(sessionData) as OAuthLoginState;
      } catch {
        console.warn("[auth/callback] corrupted OAuth state in KV store");
        return errorResponse(request, env, "Invalid or expired session", 400);
      }

      if (
        !session || session.provider !== (url.pathname.includes("/google/") ? "google" : "github") ||
        !["login", "link", "reauthorize", "web-repositories"].includes(session.intent) ||
        (session.intent === "web-repositories" && (session.provider !== "github" || session.desktopRequestId !== undefined)) ||
        (session.intent === "reauthorize" && !session.desktopRequestId) ||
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

        const callback = desktopRequestId && binding
          ? await desktopBrowserFailureCallback(
            env, desktopRequestId, binding,
            oauthError === "access_denied" ? "access_denied" : "sign_in_failed",
          )
          : null;
        const response = callback
          ? desktopBrowserRedirect(callback.toString())
          : frontend(env, session.intent === "web-repositories" ? "repository-denied" :
            oauthError === "access_denied" ? "cancelled" : "failed");
        response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
        return response;
      }

      const identity = await proveIdentity(env, session, code, verifier).catch(() => null);
      if (!identity) {
        const callback = desktopRequestId && binding && await desktopBrowserFailureCallback(env, desktopRequestId, binding, "sign_in_failed");
        if (callback) return desktopBrowserRedirect(callback.href);
        const response = frontend(env, session.restoreOnly ? "restore-failed" :
          session.intent === "web-repositories" ? "repository-failed" : "failed");
        response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
        return response;
      }
      if (session.intent !== "login") {
        const auth = await getAuthenticatedUserSession(request, env);
        if (!auth || auth.userId !== session.owner) return frontend(env, "expired");
        if (session.intent === "web-repositories") {
          const connected = identity.provider === "github" && identity.grant &&
            auth.session.providers?.includes("github") && await changeIdentity(env, auth.userId, identity);
          const response = connected ? frontend(env, undefined, "connected") : frontend(env, session.restoreOnly ? "restore-failed" : "github-mismatch");
          response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
          return response;
        }
        const key = await savePendingLink(env, session, identity);
        const label = session.restoreOnly ? "Restore existing GitHub access" : session.intent === "reauthorize" ? "Connect GitHub repositories" : "Link sign-in method";
        const returns = [frontendUrl(env)];
        if (desktopRequestId && env.DESKTOP_APP_ORIGIN) returns.push(new URL(env.DESKTOP_APP_ORIGIN));
        return renderPage(label, `
          <p>Use ${escapeHtml(identity.login)} (${identity.provider}) with the LegionCode account
            ${escapeHtml(auth.session.email || auth.session.login)}?</p>
          <form action="/auth/confirm-link" method="post">
            <input type="hidden" name="key" value="${key}">
            <button name="choice" value="confirm">${label}</button>
            <button class="secondary" name="choice" value="cancel">Cancel</button>
          </form>`, 200, desktopBrowserHeaders(returns));
      }
      const token = await signIn(env, identity);
      const response = desktopRequestId ? desktopBrowserRedirect(desktopBrowserConfirmationUrl(desktopRequestId, env.DESKTOP_APP_ORIGIN)) : frontend(env);
      response.headers.append("Set-Cookie", createSessionCookie(token));
      response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
      return response;
    } catch {
      return frontend(env, "failed");
    }
  }

  static async confirmLink(request: Request, env: Env) {
    if (request.headers.get("Origin") !== new URL(request.url).origin) return errorResponse(request, env, "Invalid origin", 403);
    const data = await request.formData();
    const key = z.string().uuid().safeParse(data.get("key"));
    if (!key.success) return frontend(env, "expired");
    const pending = await readPendingLink(request, env, key.data);
    if (!pending) return frontend(env, "expired");
    const { session, identity, auth } = pending;
    await env.SESSIONS.delete(pending.id);
    const cancelled = data.get("choice") !== "confirm";
    const linked = !cancelled && (!identity.grant || auth.session.providers?.includes("github")) &&
      await changeIdentity(env, auth.userId, identity);
    const binding = readDesktopBrowserBinding(request);
    const id = session.desktopRequestId;
    if (!linked && id && binding) {
      const url = await desktopBrowserFailureCallback(env, id, binding, cancelled ? "access_denied" : "sign_in_failed");
      if (url) return desktopBrowserRedirect(url.href);
    }
    const response = linked && id ? desktopBrowserRedirect(desktopBrowserConfirmationUrl(id, env.DESKTOP_APP_ORIGIN)) :
      frontend(env, linked ? undefined : cancelled ? "cancelled" : "conflict");
    response.headers.append("Set-Cookie", githubOAuthVerifierCookie(""));
    return response;
  }

  static async deleteAccount(request: Request, env: Env, context?: ExecutionContext) {
    if (request.headers.get("Content-Type") !== "application/json" ||
        (request.headers.has("Origin") && !getCorsHeaders(request, env)["Access-Control-Allow-Origin"])) {
      return errorResponse(request, env, "Invalid request", 403);
    }
    const input = z.object({ owner: z.string().uuid(), confirmation: z.literal("DELETE") }).strict()
      .safeParse(await request.json().catch(() => null));
    if (!input.success) return errorResponse(request, env, "Confirm account deletion", 400);
    const result = await deleteAuthenticatedAccount(request, env, input.data.owner);
    if (result === "changed") return errorResponse(request, env, "Sign in again", 401);
    if (result === "active") return errorResponse(request, env, "Stop active Cloud tasks first", 409);
    // The deletion has committed. A failed object-store request leaves a durable retry.
    const cleanup = cleanDeletedAccounts(env, input.data.owner).catch(() => {
      console.warn("Account cleanup deferred until the next scheduled run.");
    });
    if (context) context.waitUntil(cleanup);
    else await cleanup;
    return jsonResponse(request, env, { deleted: true }, {
      customHeaders: { "Set-Cookie": createExpiredSessionCookie(), "Cache-Control": "no-store" },
    });
  }

  static async remove(request: Request, env: Env) {
    const auth = await getAuthenticatedUserSession(request, env);
    if (!auth) return errorResponse(request, env, "Sign in again", 401);
    if (request.headers.get("Content-Type") !== "application/json" ||
        (request.headers.has("Origin") && !getCorsHeaders(request, env)["Access-Control-Allow-Origin"])) {
      return errorResponse(request, env, "Invalid request", 403);
    }
    const input = z.object({ method: z.enum(["github", "google", "repositories"]), owner: z.string() })
      .safeParse(await request.json().catch(() => null));
    if (!input.success || input.data.owner !== auth.userId) return errorResponse(request, env, "Account changed", 409);
    if (!await changeIdentity(env, auth.userId, input.data.method)) return errorResponse(request, env, "Keep one sign-in method", 409);
    return jsonResponse(request, env, { success: true });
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

      const { session } = authenticatedSession;

      return jsonResponse(request, env, {
        authenticated: true,
        user: {
          id: session.userId,
          providers: session.providers,
          cloudAccess: authenticatedSession.cloudAccess,
          waitlistUrl: getPrivateAlphaWaitlistUrl(env),
          login: session.login,
          avatar: session.avatar,
          email: session.email,
          name: session.name ?? null,
          githubScopes: session.githubScopes ?? [],
        },
      }, { customHeaders: { "Cache-Control": "no-store" } });
    } catch (error) {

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
    } catch {
      return errorResponse(request, env, "Logout failed", 500);
    }
  }
}
