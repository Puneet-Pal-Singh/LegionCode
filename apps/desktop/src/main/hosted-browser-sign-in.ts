import { app, dialog, shell, type BrowserWindow, type Session } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { listenForHostedAuth } from "./hosted-auth-loopback";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const SIGN_IN_TIMEOUT = 5 * 60_000;
const SESSION_CONFIRMATION_TIMEOUT = 20_000;
const SESSION_COOKIE = "legioncode_session";

export type HostedSignInIntent = "login" | "reauthorize" | "link";

interface SignInOptions {
  brainOrigin: string;
  hostedSession: Session;
  intent: HostedSignInIntent;
  provider: "github" | "google";
  owner?: string;
  signal: AbortSignal;
  onReady(reopen: (() => Promise<void>) | null): void;
  window: BrowserWindow;
}

export async function signInThroughBrowser(options: SignInOptions): Promise<boolean> {
  const { window } = options;
  while (!window.isDestroyed()) {
    const result = await waitForBrowser(options);
    if (result === "signed-in") {
      if (!window.isDestroyed()) {
        app.focus({ steal: true });
        window.show();
        window.focus();
      }
      return true;
    }
    if (result === "cancelled" || window.isDestroyed()) return false;
    const providerName = options.provider === "github" ? "GitHub" : "Google";
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      message: result === "unavailable" ? providerName + " sign-in is unavailable" : "Account access could not be confirmed",
      detail: result === "unavailable" ? "Check your connection or try again later." :
        options.intent === "login" ? "Try signing in again in your default browser." :
        "Sign in to the same LegionCode account on the web first. If this identity belongs to another account, use your original sign-in or contact support.",
      buttons: ["Try Again", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return false;
  }
  return false;
}

async function waitForBrowser(options: SignInOptions): Promise<"signed-in" | "cancelled" | "failed" | "unavailable"> {
  const { brainOrigin, hostedSession, intent, window } = options;
  const cancelled = new AbortController();
  const closeDialog = new AbortController();
  const timeout = AbortSignal.timeout(SIGN_IN_TIMEOUT);
  const signal = AbortSignal.any([cancelled.signal, timeout, options.signal]);
  const cancel = () => cancelled.abort();
  window.once("closed", cancel);
  let closeListener: (() => void) | undefined;
  try {
    // Check the selected provider without sending any handoff parameters or cookies.
    const startUrl = new URL("/login", DESKTOP_HOSTED_TARGET.appOrigin);
    startUrl.searchParams.set("provider", options.provider);
    const availability = await hostedSession.fetch(startUrl.href, {
      method: "HEAD", cache: "no-store", credentials: "omit", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    }).catch(() => null);
    signal.throwIfAborted();
    if (availability?.status !== 204 || availability.headers.get("X-LegionCode-Desktop-Login") !== "ready") {
      return "unavailable";
    }
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const listener = await listenForHostedAuth(state, signal, async (code) => {
      closeDialog.abort();
      const confirmationSignal = AbortSignal.any([signal, AbortSignal.timeout(SESSION_CONFIRMATION_TIMEOUT)]);
      await redeemHostedSignIn(hostedSession, brainOrigin, code, verifier, confirmationSignal);
    });
    closeListener = listener.close;
    startUrl.search = new URLSearchParams({ callback: listener.callbackUrl, state, challenge, intent, provider: options.provider, ...(options.owner ? { owner: options.owner } : {}) }).toString();
    signal.throwIfAborted();
    if (intent !== "login") void dialog.showMessageBox(window, {
      type: "info",
      message: "Waiting for browser sign-in",
      detail: "Finish signing in in your default browser. LegionCode will bring this window back when you're done.",
      buttons: ["Cancel"],
      cancelId: 0,
      signal: closeDialog.signal,
    }).then(
      () => { if (!closeDialog.signal.aborted) cancel(); },
      cancel,
    );
    const reopen = () => shell.openExternal(startUrl.href);
    options.onReady(reopen);
    await reopen();
    const result = await listener.result;
    return timeout.aborted ? "failed" : result;
  } catch {
    return cancelled.signal.aborted || options.signal.aborted ? "cancelled" : "failed";
  } finally {
    closeDialog.abort();
    options.onReady(null);
    closeListener?.();
    window.off("closed", cancel);
  }
}

async function redeemHostedSignIn(
  hostedSession: Session,
  brainOrigin: string,
  code: string,
  verifier: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const statusUrl = new URL("/auth/session", brainOrigin).href;
  const cookieQuery = { url: statusUrl, name: SESSION_COOKIE };
  const [previous] = await hostedSession.cookies.get(cookieQuery);
  const options = { cache: "no-store", credentials: "include", redirect: "error", signal } as const;
  const response = await hostedSession.fetch(new URL("/auth/desktop/redeem", brainOrigin).href, {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, verifier }),
  });
  if (!response.ok) throw new Error("Desktop sign-in was rejected");

  const [current] = await hostedSession.cookies.get(cookieQuery);
  if (!current?.httpOnly || !current.secure || current.value === previous?.value) {
    throw new Error("Cloud session cookie was not installed");
  }
  const status = await hostedSession.fetch(statusUrl, options);
  const session: unknown = status.ok ? await status.json() : undefined;
  if (typeof session !== "object" || session === null
    || !("authenticated" in session) || session.authenticated !== true) {
    throw new Error("Cloud session could not be verified");
  }
  await hostedSession.cookies.flushStore();
}
