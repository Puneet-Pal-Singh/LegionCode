import {
  createSessionCookie,
  getAuthenticatedUserSession,
} from "../services/AuthService";
import {
  finishDesktopBrowserHandoff,
  isDesktopBrowserHandoffPending,
  redeemDesktopBrowserHandoff,
  startDesktopBrowserHandoff,
} from "../services/auth/DesktopBrowserHandoff";
import {
  createDesktopBrowserBinding,
  desktopBrowserBindingCookie,
  desktopBrowserConfirmationUrl,
  desktopBrowserHeaders,
  desktopBrowserRedirect,
  readDesktopBrowserBinding,
  renderDesktopBrowserConfirmation,
  renderDesktopBrowserError,
} from "../services/auth/DesktopBrowserPage";
import { beginGitHubOAuth } from "../services/auth/GitHubOAuthLogin";
import { hasPrivateAlphaAccess } from "../services/auth/PrivateAlphaAccessPolicy";
import type { Env } from "../types/ai";

export class DesktopBrowserController {
  static async start(request: Request, env: Env): Promise<Response> {
    try {
      const { searchParams } = new URL(request.url);
      const reauthorize = searchParams.get("intent") === "reauthorize";
      const browserBinding = readDesktopBrowserBinding(request) ?? createDesktopBrowserBinding();
      const requestId = await startDesktopBrowserHandoff(env, {
        callback: searchParams.get("callback"),
        state: searchParams.get("state"),
        challenge: searchParams.get("challenge"),
        browserBinding,
      });
      if (!requestId) return renderDesktopBrowserError(400);

      const response = reauthorize
        ? await beginGitHubOAuth(request, env, { desktopRequestId: requestId, selectAccount: true })
        : desktopBrowserRedirect(desktopBrowserConfirmationUrl(requestId));
      if (response.status >= 400) return renderDesktopBrowserError(503);
      response.headers.append("Set-Cookie", desktopBrowserBindingCookie(browserBinding));
      return response;
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async confirm(request: Request, env: Env): Promise<Response> {
    try {
      const requestId = new URL(request.url).searchParams.get("requestId");
      const binding = readDesktopBrowserBinding(request);
      if (!requestId || !binding || !await isDesktopBrowserHandoffPending(env, requestId, binding)) {
        return renderDesktopBrowserError(400);
      }
      const authenticated = await getAuthenticatedUserSession(request, env, {
        warnOnMissingCookie: false,
      });
      if (!authenticated) {
        return await beginGitHubOAuth(request, env, { desktopRequestId: requestId });
      }
      if (!hasPrivateAlphaAccess(authenticated.session.login, env, { requestUrl: request.url })) {
        return renderDesktopBrowserError(403);
      }
      return renderDesktopBrowserConfirmation(requestId, {
        userId: authenticated.userId,
        login: authenticated.session.login,
      });
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async switchAccount(request: Request, env: Env): Promise<Response> {
    try {
      const form = await readDesktopForm(request);
      const requestId = form?.get("requestId");
      const binding = readDesktopBrowserBinding(request);
      if (typeof requestId !== "string" || !binding || !await isDesktopBrowserHandoffPending(env, requestId, binding)) {
        return renderDesktopBrowserError(400);
      }
      return await beginGitHubOAuth(request, env, { desktopRequestId: requestId, selectAccount: true });
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async approve(request: Request, env: Env): Promise<Response> {
    try {
      const form = await readDesktopForm(request);
      const requestId = form?.get("requestId");
      const expectedUserId = form?.get("expectedUserId");
      const binding = readDesktopBrowserBinding(request);
      if (typeof requestId !== "string" || typeof expectedUserId !== "string" || !binding) {
        return renderDesktopBrowserError(400);
      }
      const authenticated = await getAuthenticatedUserSession(request, env, {
        warnOnMissingCookie: false,
      });
      if (!authenticated || authenticated.userId !== expectedUserId) {
        return renderDesktopBrowserError(400);
      }
      if (!hasPrivateAlphaAccess(authenticated.session.login, env, { requestUrl: request.url })) {
        return renderDesktopBrowserError(403);
      }

      const callback = await finishDesktopBrowserHandoff(env, request, requestId, binding, expectedUserId);
      return callback ? desktopBrowserRedirect(callback.toString()) : renderDesktopBrowserError(400);
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async redeem(request: Request, env: Env): Promise<Response> {
    const headers = desktopBrowserHeaders();
    if (request.headers.get("Content-Type")?.split(";", 1)[0] !== "application/json") {
      return new Response(null, { status: 400, headers });
    }

    const body = await request.json().catch((): unknown => null);
    if (!body || typeof body !== "object" || !("code" in body) || !("verifier" in body)) {
      return new Response(null, { status: 400, headers });
    }

    try {
      const sessionToken = await redeemDesktopBrowserHandoff(env, body.code, body.verifier);
      if (!sessionToken) return new Response(null, { status: 401, headers });

      headers.set("Set-Cookie", createSessionCookie(sessionToken));
      return new Response(null, { status: 204, headers });
    } catch {
      return new Response(null, { status: 503, headers });
    }
  }
}

function readDesktopForm(request: Request): Promise<FormData> | null {
  if (
    request.headers.get("Origin") !== new URL(request.url).origin ||
    request.headers.get("Content-Type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded"
  ) {
    return null;
  }
  return request.formData();
}
