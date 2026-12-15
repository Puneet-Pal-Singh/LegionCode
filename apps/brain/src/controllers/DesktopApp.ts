import { isOAuthConfigured } from "../services/auth/AccountOAuth";
import {
  desktopBrowserHeaders,
  desktopBrowserRedirect,
  renderDesktopBrowserError,
  renderDesktopDestinations,
  renderDesktopApproval,
} from "../services/auth/DesktopBrowserPage";
import type { Env } from "../types/ai";

// The app domain only serves browser pages. OAuth and session cookies stay on the API host.
export function handleDesktopApp(request: Request, env: Env): Response {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/desktop-auth") {
    return renderDesktopDestinations(env.FRONTEND_URL);
  }
  if (request.method === "GET" && url.pathname === "/desktop-auth/confirm") {
    return renderDesktopApproval(new URL(env.GITHUB_REDIRECT_URI).origin);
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
