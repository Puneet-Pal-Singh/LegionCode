import { decryptToken, encryptToken } from "@legioncode/github-bridge";
import { z } from "zod";
import type { Env } from "../../types/ai";
import {
  extractSessionToken,
  hashSessionToken,
  redeemBrowserApprovedSession,
} from "../AuthService";

const REQUEST_TTL_MS = 10 * 60 * 1_000;
const CODE_TTL_MS = 60 * 1_000;
const OPAQUE_VALUE = /^[A-Za-z0-9_-]{43}$/u;
const SEALED_VALUE = /^[A-Za-z0-9_-]{43,1024}$/u;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/u;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const encryptedTicket = z.object({
  ciphertext: z.string(),
  iv: z.string(),
  tag: z.string(),
});

const pendingTicket = z.object({
  purpose: z.literal("desktop-sign-in-request"),
  nonce: z.string().regex(OPAQUE_VALUE),
  browserBindingHash: z.string(),
  owner: z.string().optional(),
  callbackUrl: z.string(),
  state: z.string(),
  challenge: z.string(),
  expiresAt: z.number(),
});

const approvedTicket = z.object({
  purpose: z.literal("desktop-sign-in-approval"),
  nonce: z.string().regex(OPAQUE_VALUE),
  challenge: z.string(),
  sourceSessionHash: z.string(),
  approvedUserId: z.string().uuid(),
  expiresAt: z.number(),
});

interface DesktopSignInRequest {
  owner?: string;
  callback: string | null;
  state: string | null;
  challenge: string | null;
  browserBinding: string;
}

export async function startDesktopBrowserHandoff(
  env: Env,
  values: DesktopSignInRequest,
): Promise<string | null> {
  const callback = parseLoopbackCallback(values.callback);
  if (
    !callback ||
    !isOpaqueValue(values.state) ||
    !isOpaqueValue(values.challenge) ||
    !isOpaqueValue(values.browserBinding)
  ) {
    return null;
  }

  const pending: z.infer<typeof pendingTicket> = {
    purpose: "desktop-sign-in-request",
    nonce: base64url(crypto.getRandomValues(new Uint8Array(32))),
    browserBindingHash: await hashSessionToken(values.browserBinding),
    owner: values.owner,
    callbackUrl: callback.href,
    state: values.state,
    challenge: values.challenge,
    expiresAt: Date.now() + REQUEST_TTL_MS,
  };
  return await seal(env, pending);
}

export async function hasValidDesktopBrowserRequest(
  env: Env,
  requestId: string,
  browserBinding: string,
): Promise<boolean> {
  return (await readPendingTicket(env, requestId, browserBinding)) !== null;
}

export async function desktopBrowserFailureCallback(
  env: Env,
  requestId: string,
  browserBinding: string,
  error: "access_denied" | "sign_in_failed",
): Promise<URL | null> {
  const pending = await readPendingTicket(env, requestId, browserBinding);
  if (!pending) return null;
  const callback = parseLoopbackCallback(pending.callbackUrl);
  if (!callback) return null;
  callback.searchParams.set("state", pending.state);
  callback.searchParams.set("error", error);
  return callback;
}

export async function finishDesktopBrowserHandoff(
  env: Env,
  request: Request,
  requestId: string,
  browserBinding: string,
  userId: string,
): Promise<URL | null> {
  const browserSessionToken = extractSessionToken(request);
  if (!browserSessionToken) return null;

  const pending = await readPendingTicket(env, requestId, browserBinding);
  if (!pending || (pending.owner && pending.owner !== userId)) return null;
  const callback = parseLoopbackCallback(pending.callbackUrl);
  if (!callback) return null;

  const approval: z.infer<typeof approvedTicket> = {
    purpose: "desktop-sign-in-approval",
    nonce: pending.nonce,
    challenge: pending.challenge,
    sourceSessionHash: await hashSessionToken(browserSessionToken),
    approvedUserId: userId,
    expiresAt: Math.min(pending.expiresAt, Date.now() + CODE_TTL_MS),
  };
  callback.searchParams.set("code", await seal(env, approval));
  callback.searchParams.set("state", pending.state);
  return callback;
}

export async function redeemDesktopBrowserHandoff(
  env: Env,
  code: unknown,
  verifier: unknown,
): Promise<string | null> {
  if (typeof code !== "string" || typeof verifier !== "string" || !PKCE_VERIFIER.test(verifier)) {
    return null;
  }

  const approval = approvedTicket.safeParse(await unseal(env, code));
  if (!approval.success || approval.data.expiresAt <= Date.now()) return null;

  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(verifier));
  if (base64url(new Uint8Array(digest)) !== approval.data.challenge) return null;

  // Every approval of the same native attempt maps to a single Postgres session.
  const sessionToken = await derive(env, `session:${approval.data.nonce}:${verifier}`);
  return await redeemBrowserApprovedSession(
    env,
    approval.data.sourceSessionHash,
    approval.data.approvedUserId,
    sessionToken,
    new Date(approval.data.expiresAt).toISOString(),
  );
}

async function readPendingTicket(env: Env, ticket: string, browserBinding: string) {
  if (!isOpaqueValue(browserBinding)) return null;
  const pending = pendingTicket.safeParse(await unseal(env, ticket));
  if (!pending.success || pending.data.expiresAt <= Date.now()) return null;
  return pending.data.browserBindingHash === await hashSessionToken(browserBinding) ? pending.data : null;
}

async function seal(env: Env, ticket: z.infer<typeof pendingTicket> | z.infer<typeof approvedTicket>): Promise<string> {
  const encrypted = await encryptToken(JSON.stringify(ticket), await derive(env, "ticket"));
  return base64url(textEncoder.encode(JSON.stringify(encrypted)));
}

async function unseal(env: Env, ticket: string): Promise<unknown> {
  if (!SEALED_VALUE.test(ticket)) return null;
  try {
    const bytes = Uint8Array.from(atob(ticket.replace(/-/gu, "+").replace(/_/gu, "/")), (char) => char.charCodeAt(0));
    const encrypted = encryptedTicket.parse(JSON.parse(textDecoder.decode(bytes)));
    return JSON.parse(await decryptToken(encrypted, await derive(env, "ticket"))) as unknown;
  } catch {
    return null;
  }
}

async function derive(env: Env, purpose: string): Promise<string> {
  const secret = env.GITHUB_TOKEN_ENCRYPTION_KEY;
  if (!secret?.trim()) throw new Error("Desktop sign-in is unavailable");
  const key = await crypto.subtle.importKey(
    "raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, textEncoder.encode(`legioncode:desktop-sign-in:v1:${purpose}`));
  return base64url(new Uint8Array(digest));
}

function parseLoopbackCallback(value: string | null): URL | null {
  if (!value || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/legioncode-auth$/u.test(value)) {
    return null;
  }
  const callback = URL.parse(value);
  return callback && Number(callback.port) >= 1024 ? callback : null;
}

function isOpaqueValue(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_VALUE.test(value);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}
