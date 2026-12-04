const BROWSER_BINDING_COOKIE = "__Host-legioncode_desktop_browser";
const BROWSER_BINDING_TTL_SECONDS = 600;

export function readDesktopBrowserBinding(request: Request): string | null {
  return request.headers.get("Cookie")?.match(
    /(?:^|;\s*)__Host-legioncode_desktop_browser=([A-Za-z0-9_-]{43})(?:;|$)/u,
  )?.[1] ?? null;
}

export function createDesktopBrowserBinding(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

export function desktopBrowserBindingCookie(binding: string): string {
  return `${BROWSER_BINDING_COOKIE}=${binding}; Max-Age=${BROWSER_BINDING_TTL_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function desktopBrowserConfirmationUrl(requestId: string): string {
  return `/auth/desktop/confirm?${new URLSearchParams({ requestId })}`;
}

export function desktopBrowserHeaders(): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self' https://github.com http://127.0.0.1:*; frame-ancestors 'none'",
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
}

export function desktopBrowserRedirect(location: string): Response {
  const headers = desktopBrowserHeaders();
  headers.set("Location", location);
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(null, { status: 303, headers });
}

export function renderDesktopBrowserConfirmation(
  requestId: string,
  account: { userId: string; login: string },
): Response {
  const requestField = `<input type="hidden" name="requestId" value="${escapeHtml(requestId)}">`;
  return renderPage("Sign in to LegionCode Desktop", `
    <p>Continue with the same LegionCode Cloud account you use on the web.</p>
    <form method="post" action="/auth/desktop/approve">
      ${requestField}
      <input type="hidden" name="expectedUserId" value="${escapeHtml(account.userId)}">
      <button type="submit">Continue as ${escapeHtml(account.login)}</button>
    </form>
    <form method="post" action="/auth/desktop/github">
      ${requestField}
      <button class="secondary" type="submit">Use a different GitHub account</button>
    </form>
  `, 200);
}

export function renderDesktopBrowserError(status: number): Response {
  if (status === 403) {
    return renderPage("LegionCode Cloud access is required",
      "<p>This GitHub account does not have access yet. Return to LegionCode Desktop to sign in with a different account.</p>", status);
  }
  const title = status === 503 ? "Sign-in is temporarily unavailable" : "Could not complete Desktop sign-in";
  return renderPage(title, "<p>Return to LegionCode Desktop to try again.</p>", status);
}

function renderPage(title: string, content: string, status: number): Response {
  const headers = desktopBrowserHeaders();
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <style>
      :root { color-scheme: light dark }
      body { align-items: center; display: grid; font: 1rem/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh }
      main { margin: auto; max-width: 28rem; padding: 2rem }
      h1 { font-size: 1.65rem; line-height: 1.2 }
      form { margin-top: .65rem }
      button { border: 1px solid transparent; border-radius: .5rem; cursor: pointer; font: inherit; padding: .55rem .9rem }
      button.secondary { background: transparent; border-color: currentColor; color: inherit }
    </style>
  </head>
  <body><main><h1>${title}</h1>${content}</main></body>
</html>`, { status, headers });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}
