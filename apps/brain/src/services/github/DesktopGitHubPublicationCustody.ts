import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DurableObject } from "cloudflare:workers";
import { decryptToken } from "@legioncode/github-bridge";
import { z } from "zod";
import type { Env } from "../../types/ai";
import { extractSessionToken, getAuthenticatedUserSession, hashSessionToken } from "../AuthService";
import { hasPrivateAlphaAccess } from "../auth/PrivateAlphaAccessPolicy";
import {
  DesktopGitHubPublicationTargetSchema,
  GitHubPublicationAccessDenied,
  issueGitHubInstallationCredential,
  readBoundedGitHubPublicationJson,
  readGitHubPublicationConfiguration,
  revokeGitHubInstallationCredential,
} from "./GitHubInstallationCredentials";

const recordKey = "publication-v1";
const requestTimeoutMs = 25_000;
const preflightMs = 45_000;
const mintWatchdogMs = 15_000;
const acknowledgementMs = 30_000;
const armedMs = 180_000;
const reclaimIntervalMs = 30_000;
const expirySkewMs = 60_000;
const inputLimit = 2_048;

const hex256 = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const userId = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u);
const requestIdentity = { userId, operationId: hex256, requestKey: hex256 };
const mintSchema = DesktopGitHubPublicationTargetSchema.extend({
  ...requestIdentity,
  operation: z.literal("mint"),
}).strict();
const ackSchema = z.object({ ...requestIdentity, operation: z.literal("ack"), proof: hex256 }).strict();
const closeSchema = z.object({ ...requestIdentity, operation: z.literal("close") }).strict();
export const desktopGitHubCustodyRequestSchema = z.discriminatedUnion("operation", [
  mintSchema, ackSchema, closeSchema,
]);
export const desktopGitHubCustodyStatusSchema = z.object({
  userId, operation: z.literal("status"),
}).strict();
export const desktopGitHubCustodyBodyLimit = inputLimit;

type Target = z.infer<typeof DesktopGitHubPublicationTargetSchema>;
type Identity = {
  userId: string;
  operationId: string;
  sessionHash: string;
  requestKeyHash: string;
  grantHash: string;
};
type SealedToken = { iv: string; ciphertext: string; tag: string };
type Timed = { dueAt: number };
type Bearer = { sealed: SealedToken; expiresAt: number };
type Binding = { identity: Identity; target: Target };
type BearerState = Binding & Timed & Bearer & { phase: "held" | "offered" | "armed" | "revoking" };
type RecordState =
  | (Binding & Timed & { phase: "reserved" | "minting" })
  | (Binding & { phase: "closed" })
  | (Binding & { phase: "mint_unknown"; vendorExpiryUpperBound?: number })
  | BearerState;

export function desktopGitHubCustodyReady(env: Env): boolean {
  return !!env.DESKTOP_GITHUB_PUBLICATION_CUSTODY && !!custodyKey(env) &&
    !!readGitHubPublicationConfiguration(env);
}

/** One durable owner for the original publication. A response never retires its alarm. */
export class DesktopGitHubPublicationCustody extends DurableObject<Env> {
  private revocation: Promise<boolean> | undefined;

  async fetch(request: Request): Promise<Response> {
    const signal = AbortSignal.timeout(requestTimeoutMs);
    try {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/dispatch") return desktopGitHubPublicationResponse(404, {error: "not_found"});
      const input = desktopGitHubCustodyRequestSchema.parse(
        await readBoundedGitHubPublicationJson(request.body, inputLimit, signal),
      );
      const cookie = extractSessionToken(request);
      const auth = await getAuthenticatedUserSession(request, this.env, { warnOnMissingCookie: false });
      if (!auth || !cookie) return desktopGitHubPublicationResponse(401, { error: "authentication_required" });
      if (auth.userId !== input.userId || !hasPrivateAlphaAccess(auth.session.login, this.env))
        return desktopGitHubPublicationResponse(403, { error: "access_denied" });

      const identity = {
        userId: auth.userId,
        operationId: input.operationId,
        sessionHash: await hashSessionToken(cookie),
        requestKeyHash: await hashSessionToken(input.requestKey),
        grantHash: await hashSessionToken(JSON.stringify(auth.session.encryptedToken)),
      };
      if (input.operation === "mint") return await this.mint(input, identity, request, auth, signal);

      const original = await this.ctx.storage.get<RecordState>(recordKey);
      if (!original || !sameIdentity(original.identity, identity)) return desktopGitHubPublicationResponse(404, { error: "loan_not_found" });
      if (input.operation === "ack") return await this.acknowledge(original, input);
      return await this.reclaim(true) ? desktopGitHubPublicationResponse(200, { closed: true }) : desktopGitHubPublicationResponse(503, { error: "closure_unconfirmed" });
    } catch (error) {
      if (error instanceof GitHubPublicationAccessDenied) return desktopGitHubPublicationResponse(403, { error: "access_denied" });
      return desktopGitHubPublicationResponse(503, { error: "issuer_unavailable" });
    }
  }

  async alarm(): Promise<void> {
    await this.reclaim(false);
  }

  private async mint(
    input: z.infer<typeof mintSchema>, identity: Identity, request: Request,
    auth: NonNullable<Awaited<ReturnType<typeof getAuthenticatedUserSession>>>, signal: AbortSignal,
  ): Promise<Response> {
    const configuration = readGitHubPublicationConfiguration(this.env);
    const key = custodyKey(this.env);
    if (!configuration || !key) return desktopGitHubPublicationResponse(503, { error: "issuer_unavailable" });
    const { accountId, repositoryId, owner, name } = input;
    const target = { accountId, repositoryId, owner, name };
    const binding = { identity, target };
    const reserved = await this.change((old) => old ? null : {
      ...binding, phase: "reserved", dueAt: Date.now() + preflightMs,
    });
    if (!reserved) return desktopGitHubPublicationResponse(409, { error: "publication_already_reserved" });

    try {
      const encryptedToken = auth.session.encryptedToken;
      const oauthToken = await decryptToken(encryptedToken, this.env.GITHUB_TOKEN_ENCRYPTION_KEY);
      const requireCurrentSession = async () => {
        signal.throwIfAborted();
        const current = await getAuthenticatedUserSession(request, this.env, { warnOnMissingCookie: false });
        const saved = current?.session.encryptedToken;
        if (!current || current.userId !== identity.userId || !saved ||
            saved.ciphertext !== encryptedToken.ciphertext || saved.iv !== encryptedToken.iv || saved.tag !== encryptedToken.tag ||
            !hasPrivateAlphaAccess(current.session.login, this.env))
          throw new GitHubPublicationAccessDenied();
      };
      const credential = await issueGitHubInstallationCredential({
        configuration, target, oauthToken, sessionScopes: auth.session.githubScopes, env: this.env, signal,
        requireCurrentSession,
        beforeMint: async () => {
          if (!await this.change((old) => old?.phase === "reserved" && old.dueAt > Date.now() ? {
            ...binding, phase: "minting", dueAt: Date.now() + mintWatchdogMs,
          } : null)) throw new GitHubPublicationAccessDenied();
        },
        retainMinted: async (token, expiresAt) => {
          const sealed = sealToken(key, binding, token);
          if (!await this.change((old) => {
            if (old?.phase !== "minting" && old?.phase !== "mint_unknown") return null;
            return {
              ...binding, sealed, expiresAt,
              phase: old.phase === "minting" && old.dueAt > Date.now() ? "held" : "revoking",
              dueAt: old.phase === "minting" && old.dueAt > Date.now() ? Date.now() + preflightMs : Date.now(),
            };
          })) throw new Error("Unable to retain the original GitHub credential");
        },
        retainForCleanup: (token, expiresAt) => this.retainForCleanup(binding, key, token, expiresAt),
      });
      const offered = await this.change((old) => old?.phase === "held" && old.dueAt > Date.now() && !signal.aborted ? {
        ...old, phase: "offered",
        dueAt: Math.min(old.expiresAt, Date.now() + acknowledgementMs),
      } : null);
      if (offered?.phase !== "offered" || offered.dueAt <= Date.now()) throw new GitHubPublicationAccessDenied();
      return desktopGitHubPublicationResponse(200, {
        ...target,
        expiresAt: credential.expiresAt,
        ackBy: new Date(offered.dueAt).toISOString(),
        offerChallenge: offerChallenge(credential.token, input.operationId, input.requestKey),
      });
    } catch (error) {
      await this.reclaim(true);
      throw error;
    }
  }

  private async retainForCleanup(binding: Binding, key: Buffer, token: string, expiresAt: number): Promise<void> {
    try {
      const sealed = sealToken(key, binding, token);
      const retained = await this.change((old) => {
        if (!old || !sameBinding(old, binding)) return null;
        if (old.phase === "closed") return old;
        if (old.phase === "held" || old.phase === "revoking") {
          if (unsealToken(key, old, old.sealed) !== token) return null;
          return { ...old, phase: "revoking", dueAt: Date.now() };
        }
        if (old.phase !== "minting" && old.phase !== "mint_unknown") return null;
        return { ...binding, phase: "revoking", sealed, expiresAt, dueAt: Date.now() };
      });
      if (!retained) throw new Error("Unable to reclaim the original GitHub credential");
    } catch (error) {
      // If encrypted custody still fails, preserve any observed lifetime bound.
      // A bound on its own never turns an unknown mint into a positive close.
      await this.change((old) => {
        if (!old || !sameBinding(old, binding) ||
            (old.phase !== "minting" && old.phase !== "mint_unknown")) return null;
        return { ...binding, phase: "mint_unknown", vendorExpiryUpperBound: expiresAt + expirySkewMs };
      }).catch(() => undefined);
      throw error;
    }
  }

  private async acknowledge(original: RecordState, input: z.infer<typeof ackSchema>): Promise<Response> {
    if (original.phase !== "offered")
      return desktopGitHubPublicationResponse(409, { error: "loan_unavailable" });
    const key = custodyKey(this.env);
    if (!key || original.dueAt <= Date.now()) return desktopGitHubPublicationResponse(409, { error: "loan_unavailable" });
    const token = unsealToken(key, original, original.sealed);
    const challenge = offerChallenge(token, input.operationId, input.requestKey);
    const proof = createHmac("sha256", Buffer.from(input.requestKey, "hex")).update(
      "legioncode:desktop-publish:ack:v2\n" + input.operationId + "\n" + challenge,
    ).digest();
    if (!timingSafeEqual(proof, Buffer.from(input.proof, "hex"))) return desktopGitHubPublicationResponse(403, { error: "access_denied" });
    const armed = await this.change((current) => {
      if (current?.phase !== "offered" || !sameIdentity(current.identity, original.identity) ||
          current.dueAt <= Date.now())
        return null;
      return {
        ...current, phase: "armed",
        dueAt: Math.min(current.expiresAt, Date.now() + armedMs),
      };
    });
    if (armed?.phase !== "armed" || armed.dueAt <= Date.now())
      return desktopGitHubPublicationResponse(409, { error: "loan_unavailable" });
    return desktopGitHubPublicationResponse(200, { armed: true, useUntil: new Date(armed.dueAt).toISOString(), token });
  }

  private async reclaim(force: boolean): Promise<boolean> {
    const candidate = await this.change((old) => {
      if (!old || old.phase === "closed" || old.phase === "mint_unknown") return null;
      if (!force && old.dueAt > Date.now()) return old;
      const binding = { identity: old.identity, target: old.target };
      if (!("sealed" in old)) return { ...binding, phase: old.phase === "reserved" ? "closed" : "mint_unknown" };
      if (Date.now() >= old.expiresAt + expirySkewMs)
        return { ...binding, phase: "closed" };
      return { ...old, phase: "revoking", dueAt: Date.now() + reclaimIntervalMs };
    });
    if (candidate?.phase === "revoking") return this.revoke(candidate);
    if (candidate?.phase === "closed") return true;
    if (!candidate) return (await this.ctx.storage.get<RecordState>(recordKey))?.phase === "closed";
    return false;
  }

  private async revoke(candidate: BearerState): Promise<boolean> {
    if (this.revocation) return this.revocation;
    this.revocation = (async () => {
      const key = custodyKey(this.env);
      if (!key) return false;
      try {
        await revokeGitHubInstallationCredential(unsealToken(key, candidate, candidate.sealed));
      } catch {
        // The durable alarm retains custody and retries only revocation.
        return false;
      }
      const closed = await this.change((current) => current?.phase === "revoking" ? {
        phase: "closed", identity: current.identity, target: current.target,
      } : null);
      return closed?.phase === "closed";
    })();
    try {
      return await this.revocation;
    } finally {
      this.revocation = undefined;
    }
  }

  private async change(
    decide: (old: RecordState | undefined) => RecordState | null,
  ): Promise<RecordState | null> {
    // SQLite-backed Durable Objects commit storage and alarm changes together.
    return this.ctx.storage.transaction(async () => {
      const old = await this.ctx.storage.get<RecordState>(recordKey);
      const next = decide(old);
      if (!next) return null;
      await Promise.all([
        this.ctx.storage.put(recordKey, next),
        "dueAt" in next ? this.ctx.storage.setAlarm(next.dueAt) : this.ctx.storage.deleteAlarm(),
      ]);
      return next;
    });
  }
}

function offerChallenge(token: string, operationId: string, requestKey: string): string {
  return createHmac("sha256", token).update(
    "legioncode:desktop-publish:offer:v2\n" + operationId + "\n" + requestKey,
  ).digest("hex");
}

function sameIdentity(left: Identity, right: Identity): boolean {
  return left.userId === right.userId && left.operationId === right.operationId &&
    left.sessionHash === right.sessionHash && left.requestKeyHash === right.requestKeyHash &&
    left.grantHash === right.grantHash;
}

function sameBinding(left: Binding, right: Binding): boolean {
  return sameIdentity(left.identity, right.identity) &&
    left.target.accountId === right.target.accountId && left.target.repositoryId === right.target.repositoryId &&
    left.target.owner === right.target.owner && left.target.name === right.target.name;
}

function custodyKey(env: Env): Buffer | null {
  const encoded = env.DESKTOP_GITHUB_PUBLICATION_CUSTODY_KEY;
  if (!encoded || !/^[A-Za-z0-9_-]{43}(?![\s\S])/u.test(encoded)) return null;
  const key = Buffer.from(encoded, "base64url");
  return key.length === 32 && key.toString("base64url") === encoded ? key : null;
}

function additionalData(record: Pick<RecordState, "identity" | "target">): Buffer {
  const { identity, target } = record;
  return Buffer.from(JSON.stringify([
    recordKey, identity.userId, identity.operationId, identity.sessionHash, identity.requestKeyHash, identity.grantHash,
    target.accountId, target.repositoryId, target.owner, target.name,
  ]));
}

function sealToken(key: Buffer, record: Pick<RecordState, "identity" | "target">, token: string): SealedToken {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(additionalData(record));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64url"), ciphertext: ciphertext.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url") };
}

function unsealToken(key: Buffer, record: Pick<RecordState, "identity" | "target">, sealed: SealedToken): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64url"));
  decipher.setAAD(additionalData(record));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
  const token = Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64url")), decipher.final()]);
  try { return token.toString("utf8"); } finally { token.fill(0); }
}

export function desktopGitHubPublicationResponse(status: number, payload: object): Response {
  const body = payload instanceof ArrayBuffer ? payload : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
      "Content-Type": "application/json; charset=utf-8",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
