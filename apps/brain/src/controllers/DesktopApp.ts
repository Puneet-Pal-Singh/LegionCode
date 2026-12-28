import { isOAuthConfigured } from "../services/auth/AccountOAuth";
import {
  desktopBrowserHeaders,
  desktopBrowserRedirect,
  renderDesktopBrowserError,
  renderDesktopComplete,
  renderDesktopApproval,
} from "../services/auth/DesktopBrowserPage";
import type { Env } from "../types/ai";

// The app domain only serves browser pages. OAuth and session cookies stay on the API host.
export async function handleDesktopApp(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (env.AGENTS_ORIGIN && url.pathname === "/") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    return desktopBrowserRedirect("/agents");
  }
  if (env.AGENTS_ORIGIN && (url.pathname === "/agents" || url.pathname.startsWith("/agents/"))) {
    return serveAgents(request.method, url.pathname, env.AGENTS_ORIGIN);
  }
  if (request.method === "GET" && url.pathname === "/desktop-auth") {
    return renderDesktopComplete();
  }
  if (request.method === "GET" && url.pathname === "/desktop-auth/confirm") {
    return renderDesktopApproval(new URL(env.GITHUB_REDIRECT_URI).origin, env.FRONTEND_URL);
  }
  if (url.pathname !== "/login") return renderDesktopBrowserError(404);
  if (request.method !== "GET" && request.method !== "HEAD") return renderDesktopBrowserError(405);

  const provider = url.searchParams.get("provider");
  if (provider !== "github" && provider !== "google") return renderDesktopBrowserError(400);
  const ready = env.HYPERDRIVE?.connectionString && env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim() && isOAuthConfigured(env, provider);
  if (request.method === "HEAD") {
    const headers = desktopBrowserHeaders();
    headers.set("X-LegionCode-Desktop-Login", ready ? "ready" : "unavailable");
    return new Response(null, { status: ready ? 204 : 503, headers });
  }
  if (!ready) return renderDesktopBrowserError(503);

  const start = new URL("/auth/desktop/start", env.GITHUB_REDIRECT_URI);
  for (const key of ["callback", "state", "challenge", "provider", "intent", "owner"]) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) return renderDesktopBrowserError(400);
    if (values[0] !== undefined) start.searchParams.set(key, values[0]);
  }
  return desktopBrowserRedirect(start.href);
}

// Dev has no landing-site proxy. Only fetch static content from its configured
// Pages origin, without forwarding browser cookies, query params or redirects.
async function serveAgents(method: string, pathname: string, origin: string): Promise<Response> {
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405 });
  const path = pathname.slice("/agents".length);
  const asset = path.startsWith("/assets/") || path.startsWith("/licenses/") || path === "/manifest.webmanifest";
  const target = new URL(origin);
  target.pathname = asset ? path : "/";
  try {
    const response = await fetch(target, { method, redirect: "manual" });
    const type = response.headers.get("Content-Type") ?? "";
    if (asset && type.startsWith("text/html")) return new Response(null, { status: 404 });
    if (!response.ok) return new Response(null, { status: response.status >= 400 ? response.status : 502 });
    return new Response(response.body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": asset ? response.headers.get("Cache-Control") ?? "no-cache" : "no-cache",
        "X-Content-Type-Options": "nosniff",
        // Cross-origin form posts to the API need the app origin, never the page URL.
        "Referrer-Policy": "strict-origin",
      },
    });
  } catch {
    return new Response("Web Agents is temporarily unavailable. Please try again.", { status: 502 });
  }
}
