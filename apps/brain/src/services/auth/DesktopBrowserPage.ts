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

export function desktopBrowserConfirmationUrl(requestId: string, appOrigin?: string): string {
  if (appOrigin) return new URL("/desktop-auth/confirm#" + encodeURIComponent(requestId), appOrigin).href;
  return `/auth/desktop/confirm?${new URLSearchParams({ requestId })}`;
}

export function desktopBrowserHeaders(formRedirects?: readonly URL[]): Headers {
  // Chromium checks form-action again when a POST returns a redirect.
  const destinations = formRedirects
    ? [...new Set(formRedirects.map(url => url.origin))].join(" ")
    : "https://accounts.google.com https://github.com";
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self' ${destinations} http://127.0.0.1:*; frame-ancestors 'none'`,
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

export function renderDesktopBrowserError(status: number): Response {
  const title = status === 503 ? "Sign-in is temporarily unavailable" : "Could not complete Desktop sign-in";
  return renderPage(title, "<p>Return to LegionCode Desktop to try again.</p>", status);
}

export function renderPage(title: string, content: string, status: number, headers = desktopBrowserHeaders()): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <style>
      :root { color-scheme: dark }
      * { box-sizing: border-box }
      body { margin: 0; min-height: 100vh; background: #000; color: #f5f5f6; font: 14px/1.5 system-ui, sans-serif;
        display: grid; grid-template-rows: auto 1fr auto; -webkit-font-smoothing: antialiased }
      header { padding: clamp(22px, 3.3vw, 40px); font-size: 20px; font-weight: 650; letter-spacing: -.55px }
      header span { color: #929299 }
      main { width: min(352px, 100% - 48px); text-align: center; margin: auto; padding: 24px 0 80px; overflow-wrap: anywhere }
      h1 { margin: 0; font-size: clamp(24px, 3vw, 29px); line-height: 1.25; letter-spacing: -.95px; font-weight: 580; text-wrap: balance }
      p { margin: 10px 0 32px; color: #a1a1aa }
      button, a { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; min-height: 42px;
        margin-top: 10px; padding: 9px 14px; border: 1px solid #363636; border-radius: 8px; color: #f4f4f5;
        background: #212121; cursor: pointer; font: inherit; font-weight: 500; text-decoration: none }
      .secondary { background: #141415; border-color: #29292b }
      :is(button, a):hover { background: #2c2c2c }
      button.cancel { background: transparent; color: #a1a1aa; border: 0; width: auto; margin: 12px auto 0; font-size: 13px }
      button.cancel:hover { color: white }
      :focus-visible { outline: 2px solid white; outline-offset: 4px }
      svg { width: 17px; height: 17px; stroke: currentColor; stroke-width: 1.7; fill: none; stroke-linecap: round; stroke-linejoin: round }
      footer { text-align: center; font-size: 12px; color: #8e8e96; padding: 22px 0 28px }
    </style>
  </head>
  <body>
    <header>Legion<span>Code</span></header>
    <main><h1>${escapeHtml(title)}</h1>${content}</main>
    <footer>LegionCode Desktop</footer>
  </body>
</html>`, { status, headers });
}

export function renderDesktopComplete(): Response {
  return renderPage(
    "Desktop sign-in complete",
    '<p>You can close this tab and return to LegionCode.</p><a href="legioncode://open" rel="noreferrer">Open LegionCode</a>',
    200,
  );
}

function destinationForm(frontendUrl: string, apiOrigin: string, account?: {
  requestId: string; userId: string; login: string;
}): string {
  return `
    <p role="status">${account ? "Signed in as " + escapeHtml(account.login) : "Checking your account…"}</p>
    <form ${account ? "" : "hidden"} method="post" action="${apiOrigin}/auth/desktop/approve">
      <input type="hidden" name="requestId" value="${escapeHtml(account?.requestId ?? "")}">
      <input type="hidden" name="expectedUserId" value="${escapeHtml(account?.userId ?? "")}">
      <button type="submit">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" rx="2" width="20" height="14"/><path d="M12 17v4m-4 0h8"/></svg>
        Continue on desktop
      </button>
      <a class="secondary" href="${escapeHtml(frontendUrl)}" rel="noreferrer">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="18" rx="2.5"/><path d="M2 9h20M6 6h.15M9 6h.15"/></svg>
        Continue to Web Agents
      </a>
      <button type="submit" class="cancel" formaction="${apiOrigin}/auth/desktop/cancel">Cancel</button>
    </form>`;
}

export function renderDesktopBrowserConfirmation(
  requestId: string,
  account: { userId: string; login: string },
  frontendUrl: string,
): Response {
  return renderPage("Continue in LegionCode", destinationForm(frontendUrl, "", { ...account, requestId }), 200);
}

// Only the API origin can read its host-only binding and session cookies. Resolve
// the account there, then require an explicit POST for that exact identity.
export function renderDesktopApproval(apiOrigin: string, frontendUrl: string): Response {
  const headers = desktopBrowserHeaders();
  const nonce = createDesktopBrowserBinding();
  headers.set("Referrer-Policy", "strict-origin");
  headers.set("Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src ${apiOrigin}; ` +
    `base-uri 'none'; form-action 'self' ${apiOrigin} http://127.0.0.1:*; frame-ancestors 'none'`);
  return renderPage("Continue in LegionCode", `
    ${destinationForm(frontendUrl, apiOrigin)}
    <noscript>Enable JavaScript and try again from Desktop.</noscript>
    <script nonce="${nonce}">
      const requestId = location.hash.slice(1);
      history.replaceState(null, "", location.pathname);
      const message = document.querySelector("p");
      async function loadAccount() {
        if (!/^[A-Za-z0-9_-]{43,1024}$/.test(requestId)) throw new Error();
        const response = await fetch("${apiOrigin}/auth/desktop/confirm?requestId=" + requestId,
          { credentials: "include", redirect: "error", referrerPolicy: "no-referrer" });
        if (!response.ok) throw new Error();
        const account = await response.json();
        const form = document.querySelector("form");
        form.elements.requestId.value = requestId;
        form.elements.expectedUserId.value = account.userId;
        message.textContent = "Signed in as " + account.login;
        form.hidden = false;
      }
      loadAccount().catch(() => {
        message.textContent = "Could not confirm this request. Return to Desktop and sign in again.";
      });
    </script>`, 200, headers);
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}
