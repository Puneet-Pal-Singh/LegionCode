import { Buffer } from "node:buffer";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Env } from "../../types/ai";
import { getAuthenticatedUserSession } from "../AuthService";
import {
  desktopGitHubCustodyReady,
  desktopGitHubCustodyRequestSchema,
  hostedGitHubPublicationClosureRequestSchema,
  hostedDraftDispatchRequestSchema,
} from "./DesktopGitHubPublicationCustody";
import {
  DesktopGitHubPublicationTargetSchema,
  readBoundedGitHubPublicationJson,
  revokeGitHubInstallationCredential,
} from "./GitHubInstallationCredentials";

const issuerOrigin = "https://desktop-publication.internal";
const mintTimeoutMs = 25_000;
const handoffTimeoutMs = 10_000;
const maximumResponseBytes = 8 * 1024;
const timestamp = z.string().datetime({ offset: true });
const hex256 = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const token = z.string().max(1_024).regex(/^ghs_[A-Za-z0-9_.-]{36,}(?![\s\S])/u);
const offerSchema = DesktopGitHubPublicationTargetSchema.extend({
  expiresAt: timestamp,
  ackBy: timestamp,
  offerChallenge: hex256,
}).strict();
const bearerSchema = z.object({ token });
const armedSchema = bearerSchema.extend({ armed: z.literal(true), useUntil: timestamp }).strict();
const closedSchema = z.object({ closed: z.literal(true) }).strict();
const dispatchedSchema = z.object({ dispatched: z.literal(true) }).strict();

type CustodyRequest = z.infer<typeof desktopGitHubCustodyRequestSchema>;
type PublicationTarget = z.infer<typeof DesktopGitHubPublicationTargetSchema>;
type PublicationLoan = Readonly<{
  env: Env;
  request: Request;
  userId: string;
  operationId: string;
  target: PublicationTarget;
  signal: AbortSignal;
}>;

const loanState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unused") }).strict(),
  z.object({ state: z.literal("active") }).strict(),
  z.object({ state: z.literal("retryable") }).strict(),
  z.object({ state: z.literal("closed"), draftSha256: hex256.optional() }).strict(),
]);

export async function readHostedGitHubPublicationLoan(input: PublicationLoan) {
  const { request, env, userId, operationId, target } = input;
  const namespace = env.DESKTOP_GITHUB_PUBLICATION_CUSTODY;
  const cookie = request.headers.get("Cookie");
  if (!namespace || !cookie) return null;
  const payload = hostedGitHubPublicationClosureRequestSchema.parse({ ...target, userId, operationId });
  const issuer = namespace.get(namespace.idFromName(JSON.stringify([userId, operationId])));
  const signal = AbortSignal.any([request.signal, input.signal, AbortSignal.timeout(handoffTimeoutMs)]);
  try {
    return loanState.parse(await postIssuer(issuer, cookie,
      "/hosted-closure", payload, signal));
  } catch {
    return null;
  }
}

export class HostedGitHubPublicationCredentialClosureUnconfirmed extends Error {
  constructor() {
    super("The original GitHub publication credential closure is unconfirmed");
    this.name = "HostedGitHubPublicationCredentialClosureUnconfirmed";
  }
}

/** Borrow from the same durable issuer used by Desktop Main. The trusted Brain
 * callback receives the bearer for this operation only. Cleanup owns its own
 * deadline so the initiating request can stop without abandoning the loan. */
export async function withHostedGitHubPublicationCredential<T>(
  input: PublicationLoan & { draftSha256?: string; assertCurrent(): Promise<void> },
  use: (token: string, signal: AbortSignal, markDraftDispatch: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const { env, request, userId, operationId } = input;
  const custody = env.DESKTOP_GITHUB_PUBLICATION_CUSTODY;
  const cookie = request.headers.get("Cookie");
  if (!custody || !cookie || !desktopGitHubCustodyReady(env)) throw unavailable();
  const target = DesktopGitHubPublicationTargetSchema.parse(input.target);
  const signal = AbortSignal.any([input.signal, request.signal]);
  const requestKey = randomBytes(32).toString("hex");
  const identity = { userId, operationId, requestKey };
  const mint = desktopGitHubCustodyRequestSchema.parse({ operation: "mint", ...identity, ...target });
  const issuer = custody.get(custody.idFromName(JSON.stringify([userId, operationId])));

  const authenticate = async () => {
    signal.throwIfAborted();
    const auth = await getAuthenticatedUserSession(request, env, { warnOnMissingCookie: false });
    if (!auth || auth.userId !== userId || !auth.cloudAccess || !auth.session.encryptedToken) throw unavailable();
    return auth.session.encryptedToken;
  };
  const originalGrant = await authenticate();
  const assertCurrent = async () => {
    signal.throwIfAborted();
    await input.assertCurrent();
    const currentGrant = await authenticate();
    if (currentGrant.ciphertext !== originalGrant.ciphertext || currentGrant.iv !== originalGrant.iv ||
        currentGrant.tag !== originalGrant.tag) throw unavailable();
  };

  await assertCurrent();
  signal.throwIfAborted();
  let originalBearer: string | undefined;
  try {
    // Mint and ACK are never cancelled by the initiating request after dispatch.
    const mintPath = input.draftSha256 ? "/hosted-draft-credential" : "/dispatch";
    const offer = offerSchema.parse(await postIssuer(issuer, cookie, mintPath, mint, AbortSignal.timeout(mintTimeoutMs)));
    if (offer.accountId !== target.accountId || offer.repositoryId !== target.repositoryId ||
        offer.owner !== target.owner || offer.name !== target.name) throw unavailable();
    const expiresAt = Date.parse(offer.expiresAt);
    const ackBy = Date.parse(offer.ackBy);
    const now = Date.now();
    const lifetime = expiresAt - now;
    if (!Number.isFinite(lifetime) || lifetime < 60_000 || lifetime > 3_660_000 ||
        !Number.isFinite(ackBy) || ackBy <= now || ackBy > now + 30_000 || ackBy >= expiresAt) throw unavailable();

    const proof = createHmac("sha256", Buffer.from(requestKey, "hex"))
      .update(`legioncode:desktop-publish:ack:v2\n${operationId}\n${offer.offerChallenge}`)
      .digest("hex");
    await assertCurrent();
    signal.throwIfAborted();
    if (Date.now() >= ackBy) throw unavailable();
    const response = await requestIssuer(issuer, cookie, { operation: "ack", ...identity, proof }, handoffTimeoutMs);
    const bearer = bearerSchema.safeParse(response);
    if (bearer.success) {
      const challenge = createHmac("sha256", bearer.data.token)
        .update(`legioncode:desktop-publish:offer:v2\n${operationId}\n${requestKey}`)
        .digest();
      if (timingSafeEqual(challenge, Buffer.from(offer.offerChallenge, "hex"))) originalBearer = bearer.data.token;
    }
    const armed = armedSchema.safeParse(response);
    if (!armed.success || !originalBearer) throw unavailable();
    const useUntil = Date.parse(armed.data.useUntil);
    if (!Number.isFinite(useUntil) || useUntil > expiresAt || useUntil > Date.now() + 180_000) throw unavailable();

    await assertCurrent();
    signal.throwIfAborted();
    const remaining = useUntil - Date.now();
    if (remaining <= 0) throw unavailable();
    const useSignal = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
    return await use(originalBearer, useSignal, async () => {
      const marker = hostedDraftDispatchRequestSchema.parse({
        ...identity, operation: "mark-draft-dispatch", draftSha256: input.draftSha256,
      });
      useSignal.throwIfAborted();
      // The issuer will issue a draft again only after verifying that this
      // original loan positively closed without recording a dispatch.
      dispatchedSchema.parse(await postIssuer(issuer, cookie, "/hosted-draft-dispatch", marker,
        AbortSignal.timeout(handoffTimeoutMs)));
      useSignal.throwIfAborted();
    });
  } finally {
    try {
      closedSchema.parse(await requestIssuer(issuer, cookie, { operation: "close", ...identity }, handoffTimeoutMs));
    } catch {
      if (!originalBearer) throw new HostedGitHubPublicationCredentialClosureUnconfirmed();
      try {
        await revokeGitHubInstallationCredential(originalBearer);
      } catch {
        throw new HostedGitHubPublicationCredentialClosureUnconfirmed();
      }
    }
  }
}

async function requestIssuer(
  issuer: Pick<import("@cloudflare/workers-types").DurableObjectStub, "fetch">,
  cookie: string,
  payload: CustodyRequest,
  timeoutMs: number,
): Promise<unknown> {
  return await postIssuer(issuer, cookie, "/dispatch", payload, AbortSignal.timeout(timeoutMs));
}

async function postIssuer(
  issuer: Pick<import("@cloudflare/workers-types").DurableObjectStub, "fetch">,
  cookie: string,
  path: "/dispatch" | "/hosted-closure" | "/hosted-draft-credential" | "/hosted-draft-dispatch",
  payload: object,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    const response = await issuer.fetch(issuerOrigin + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: signal as import("@cloudflare/workers-types").AbortSignal,
    });
    try {
      if (response.status !== 200 || response.redirected ||
          !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")) throw unavailable();
      return await readBoundedGitHubPublicationJson(response.body as ReadableStream<Uint8Array> | null, maximumResponseBytes, signal);
    } finally {
      await response.body?.cancel().catch(() => undefined);
    }
  } catch {
    throw unavailable();
  }
}

function unavailable(): Error {
  return new Error("The GitHub publication credential is unavailable");
}
