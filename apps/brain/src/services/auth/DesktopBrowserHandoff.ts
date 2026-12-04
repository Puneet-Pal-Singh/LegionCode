import { PostgresDesktopBrowserHandoffRepository } from "@repo/persistence";
import type { Env } from "../../types/ai";
import {
  createOpaqueSessionCredentials,
  extractSessionToken,
  hashSessionToken,
  withAuthPostgresClient,
} from "../AuthService";

const LOOPBACK_PATH = "/legioncode-auth";
const REQUEST_TTL_MS = 10 * 60 * 1_000;
const CODE_TTL_MS = 60 * 1_000;
const OPAQUE_VALUE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

interface DesktopSignInRequest {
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

  const requestId = newOpaqueValue();
  const browserBindingHash = await hashSessionToken(values.browserBinding);
  const state = values.state;
  const challenge = values.challenge;
  await withHandoffRepository(env, (repository) =>
    repository.start({
      requestId,
      browserBindingHash,
      callbackUrl: callback.href,
      state,
      challenge,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS).toISOString(),
    }),
  );
  return requestId;
}

export async function isDesktopBrowserHandoffPending(
  env: Env,
  requestId: string,
  browserBinding: string,
): Promise<boolean> {
  if (!isOpaqueValue(requestId) || !isOpaqueValue(browserBinding)) {
    return false;
  }
  const browserBindingHash = await hashSessionToken(browserBinding);
  return await withHandoffRepository(env, (repository) =>
    repository.isPending(requestId, browserBindingHash),
  );
}

export async function finishDesktopBrowserHandoff(
  env: Env,
  request: Request,
  requestId: string,
  browserBinding: string,
  expectedUserId: string,
): Promise<URL | null> {
  const browserSessionToken = extractSessionToken(request);
  if (!browserSessionToken || !isOpaqueValue(requestId) || !isOpaqueValue(browserBinding)) {
    return null;
  }
  const code = newOpaqueValue();
  const [browserBindingHash, browserSessionHash, codeHash] = await Promise.all([
    hashSessionToken(browserBinding),
    hashSessionToken(browserSessionToken),
    hashSessionToken(code),
  ]);
  const approved = await withHandoffRepository(env, (repository) =>
    repository.approve({
      requestId,
      browserBindingHash,
      browserSessionHash,
      expectedUserId,
      codeHash,
      codeExpiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString(),
    }),
  );
  const callback = parseLoopbackCallback(approved?.callback_url ?? null);
  if (!approved || !callback) {
    return null;
  }
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", approved.desktop_state);
  return callback;
}

export async function redeemDesktopBrowserHandoff(
  env: Env,
  code: unknown,
  verifier: unknown,
): Promise<string | null> {
  if (
    !isOpaqueValue(code) ||
    typeof verifier !== "string" ||
    !PKCE_VERIFIER.test(verifier)
  ) {
    return null;
  }

  const [codeHash, challenge, credentials] = await Promise.all([
    hashSessionToken(code),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    createOpaqueSessionCredentials(new Date()),
  ]);
  const redeemed = await withHandoffRepository(env, (repository) =>
    repository.redeem({
      codeHash,
      challenge: base64url(new Uint8Array(challenge)),
      sessionHash: credentials.sessionHash,
      sessionExpiresAt: credentials.expiresAt,
    }),
  );
  return redeemed ? credentials.token : null;
}

function parseLoopbackCallback(value: string | null): URL | null {
  if (!value || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/legioncode-auth$/.test(value)) {
    return null;
  }
  const callback = URL.parse(value);
  if (!callback || callback.pathname !== LOOPBACK_PATH || Number(callback.port) < 1024) {
    return null;
  }
  return callback;
}

function isOpaqueValue(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_VALUE.test(value);
}

function newOpaqueValue(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function withHandoffRepository<T>(
  env: Env,
  callback: (repository: PostgresDesktopBrowserHandoffRepository) => Promise<T>,
): Promise<T> {
  return await withAuthPostgresClient(env, (client) =>
    callback(new PostgresDesktopBrowserHandoffRepository(client)),
  );
}
