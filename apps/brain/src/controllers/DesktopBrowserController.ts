import {
  createSessionCookie,
  getAuthenticatedUserSession,
} from "../services/AuthService";
import {
  desktopBrowserFailureCallback,
  finishDesktopBrowserHandoff,
  hasValidDesktopBrowserRequest,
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
import { beginOAuth } from "../services/auth/AccountOAuth";
import type { Env } from "../types/ai";

export class DesktopBrowserController {
  static async start(request: Request, env: Env): Promise<Response> {
    try {
      const { searchParams } = new URL(request.url);
      const requested = searchParams.get("intent") ?? "login";
      const restoreOnly = requested === "restore";
      const intent = restoreOnly ? "reauthorize" : requested;
      const provider = searchParams.get("provider") ?? "github";
      if ((provider !== "github" && provider !== "google") ||
          (intent !== "login" && intent !== "link" && intent !== "reauthorize") ||
          (intent === "reauthorize" && provider !== "github")) return renderDesktopBrowserError(400);
      const browserBinding = readDesktopBrowserBinding(request) ?? createDesktopBrowserBinding();
      const requestId = await startDesktopBrowserHandoff(env, {
        owner: intent === "login" ? undefined : searchParams.get("owner") ?? undefined,
        callback: searchParams.get("callback"),
        state: searchParams.get("state"),
        challenge: searchParams.get("challenge"),
        browserBinding,
      });
      if (!requestId) return renderDesktopBrowserError(400);

      const owner = intent === "login" ? undefined : await getAuthenticatedUserSession(request, env);
      if (intent !== "login" && (!owner || owner.userId !== searchParams.get("owner") ||
          (restoreOnly && !owner.session.providers?.includes("github")))) {
        const callback = await desktopBrowserFailureCallback(env, requestId, browserBinding, "sign_in_failed");
        return callback ? desktopBrowserRedirect(callback.href) : renderDesktopBrowserError(400);
      }
      const response = await beginOAuth(request, env, {
        desktopRequestId: requestId, provider, intent, owner: owner?.userId, restoreOnly, selectAccount: !restoreOnly,
      });
      if (response.status >= 400) {
        const callback = await desktopBrowserFailureCallback(env, requestId, browserBinding, "sign_in_failed");
        return callback ? desktopBrowserRedirect(callback.href) : renderDesktopBrowserError(503);
      }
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
      if (!requestId || !binding || !await hasValidDesktopBrowserRequest(env, requestId, binding)) {
        return renderDesktopBrowserError(400);
      }
      const authenticated = await getAuthenticatedUserSession(request, env, {
        warnOnMissingCookie: false,
      });
      if (!authenticated) {
        return renderDesktopBrowserError(401);
      }
      const account = { userId: authenticated.userId, login: authenticated.session.login };
      if (env.DESKTOP_APP_ORIGIN && request.headers.get("Origin") === env.DESKTOP_APP_ORIGIN) {
        const headers = desktopBrowserHeaders();
        headers.set("Access-Control-Allow-Origin", env.DESKTOP_APP_ORIGIN);
        headers.set("Access-Control-Allow-Credentials", "true");
        headers.set("Vary", "Origin");
        return Response.json(account, { headers });
      }
      return renderDesktopBrowserConfirmation(requestId, account, env.FRONTEND_URL);
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async cancel(request: Request, env: Env): Promise<Response> {
    try {
      const form = await readDesktopForm(request, env);
      const requestId = form?.get("requestId");
      const binding = readDesktopBrowserBinding(request);
      if (typeof requestId !== "string" || !binding || !await hasValidDesktopBrowserRequest(env, requestId, binding)) {
        return renderDesktopBrowserError(400);
      }
      const callback = await desktopBrowserFailureCallback(env, requestId, binding, "access_denied");
      return callback ? desktopBrowserRedirect(callback.href) : renderDesktopBrowserError(400);
    } catch {
      return renderDesktopBrowserError(503);
    }
  }

  static async approve(request: Request, env: Env): Promise<Response> {
    try {
      const form = await readDesktopForm(request, env);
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

      const callback = await finishDesktopBrowserHandoff(env, request, requestId, binding, authenticated.userId);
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

function readDesktopForm(request: Request, env: Env): Promise<FormData> | null {
  const origin = request.headers.get("Origin");
  if (
    !origin || (origin !== new URL(request.url).origin && origin !== env.DESKTOP_APP_ORIGIN) ||
    request.headers.get("Content-Type")?.split(";", 1)[0] !== "application/x-www-form-urlencoded"
  ) {
    return null;
  }
  return request.formData();
}
