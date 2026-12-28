import { app, dialog, session, shell, type BrowserWindow, type Session } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { listenForHostedAuth } from "./hosted-auth-loopback";
import { SESSION_COOKIE } from "./account-profile";
import { readHostedSession } from "./hosted-session";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

const SIGN_IN_TIMEOUT = 5 * 60_000;
const SESSION_CONFIRMATION_TIMEOUT = 20_000;

export type HostedSignInIntent = "login" | "reauthorize" | "restore" | "link";

interface SignInOptions {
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
    const target = DESKTOP_HOSTED_TARGET.target;
    const unavailable = result !== "failed";
    const availabilityDetail = result === "unreachable"
      ? `Desktop could not reach the ${target} sign-in service. Check your connection and try again.`
      : result === "unavailable"
        ? `${providerName} sign-in is not ready on the ${target} service. Try again later.`
        : `The ${target} service did not confirm browser sign-in support. Check your Desktop build and service version.`;
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      message: unavailable ? providerName + " sign-in is unavailable" : "Account access could not be confirmed",
      detail: unavailable ? availabilityDetail :
        options.intent === "restore" ? "Couldn’t restore repository access for the linked GitHub account. No new permissions were requested." :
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

async function waitForBrowser(options: SignInOptions): Promise<"signed-in" | "cancelled" | "failed" | "unavailable" | "unreachable" | "incompatible"> {
  const { hostedSession, intent, window } = options;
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
    if (!availability) return "unreachable";
    const readiness = availability.headers.get("X-LegionCode-Desktop-Login");
    if (availability.status === 503 || readiness === "unavailable") return "unavailable";
    if (availability.status !== 204 || readiness !== "ready") return "incompatible";
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const listener = await listenForHostedAuth(state, signal, async (code) => {
      closeDialog.abort();
      const confirmationSignal = AbortSignal.any([signal, AbortSignal.timeout(SESSION_CONFIRMATION_TIMEOUT)]);
      await redeemHostedSignIn(hostedSession, code, verifier, confirmationSignal,
        intent === "login" ? undefined : options.owner);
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
    return timeout.aborted && result === "cancelled" ? "failed" : result;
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
  code: string,
  verifier: string,
  signal: AbortSignal,
  expectedOwner?: string,
): Promise<void> {
  signal.throwIfAborted();
  const cookie = await verifyCandidateSession(code, verifier, signal, expectedOwner);
  signal.throwIfAborted();
  await hostedSession.cookies.set(cookie);
  await hostedSession.cookies.flushStore();
}

async function verifyCandidateSession(code: string, verifier: string, signal: AbortSignal, expectedOwner?: string) {
  // An aborted or rejected exchange must never set a cookie in the live account.
  const candidate = session.fromPartition(`desktop-sign-in-${randomBytes(16).toString("hex")}`, { cache: false });
  const { brainOrigin } = DESKTOP_HOSTED_TARGET;
  try {
    const response = await candidate.fetch(new URL("/auth/desktop/redeem", brainOrigin).href, {
      cache: "no-store", credentials: "include", redirect: "error", signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, verifier }),
    });
    if (response.status !== 204) throw new Error("Desktop sign-in was rejected");

    const query = { url: brainOrigin, name: SESSION_COOKIE };
    const cookies = await candidate.cookies.get(query);
    const cookie = cookies[0];
    if (cookies.length !== 1 || !cookie?.httpOnly || !cookie.secure || !cookie.hostOnly ||
        cookie.path !== "/" || !cookie.value || !cookie.expirationDate) {
      throw new Error("Cloud session cookie was not installed");
    }
    const confirmed = await readHostedSession(candidate, signal);
    if (!confirmed.authenticated || (expectedOwner !== undefined && confirmed.user.id !== expectedOwner)) {
      throw new Error("Cloud session identity could not be verified");
    }

    return {
      ...query, value: cookie.value, path: "/", secure: true, httpOnly: true,
      sameSite: "lax" as const, expirationDate: cookie.expirationDate,
    };
  } finally {
    await candidate.clearStorageData({ storages: ["cookies"] });
  }
}
