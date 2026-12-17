import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { encodeNativeDeploymentClaims, NATIVE_DEPLOYMENT_MAX_LIFETIME_MS } from "../../apps/secure-agent-api/src/core/NativeDeploymentWire.mjs";

const devBucket = "legioncode-artifacts-dev";
const receiptLimit = 16 * 1024;
const requestTimeoutMs = 15_000;
const accountIdPattern = /^[a-f0-9]{32}(?![\s\S])/u;
const workerVersionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const writeIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/u;
const sha256Pattern = /^[a-f0-9]{64}(?![\s\S])/u;
const signaturePattern = /^[a-f0-9]{128}(?![\s\S])/u;
const etagPattern = /^"[a-f0-9]{32}"(?![\s\S])/u;

/** Publish to the development Worker's observed receipt key. Renewal requires
 * both the operator's ETag and an authenticated previous receipt for this release. */
export async function publishNativeDevDeploymentReceipt({
  receipt, receiptPublicKey, previousEtag, s3Credentials,
}, fetchImpl = fetch) {
  const now = Date.now();
  const claims = receipt?.claims;
  const accountId = claims?.accountId;
  const workerVersionId = claims?.workerVersionId;
  if (!matches(accountId, accountIdPattern) || !matches(workerVersionId, workerVersionPattern) ||
      !matches(receiptPublicKey, sha256Pattern) ||
      (previousEtag !== undefined && !matches(previousEtag, etagPattern))) throw failure("INPUT_REQUIRED");
  const publicKey = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(receiptPublicKey, "hex").toString("base64url") },
    format: "jwk",
  });
  assertSignedReceipt(receipt, publicKey, now);
  if (now >= claims.expiresAt) throw failure("EXPIRED");
  const payload = Buffer.from(`${JSON.stringify(receipt)}\n`);
  if (payload.length > receiptLimit) throw failure("INPUT_REQUIRED");
  const { key, request } = await openDevReceiptObject({ accountId, workerVersionId, s3Credentials, fetchImpl });
  if (previousEtag !== undefined) {
    const prior = await readCurrentReceipt(request);
    if (prior.etag !== previousEtag) throw failure("RENEWAL_CONFLICT");
    let previous;
    try {
      previous = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(prior.payload));
      assertSignedReceipt(previous, publicKey, now);
    } catch { throw failure("RENEWAL_CONFLICT"); }
    const sameRelease = Buffer.from(encodeNativeDeploymentClaims({ ...previous.claims,
      issuedAt: claims.issuedAt, expiresAt: claims.expiresAt,
    })).equals(encodeNativeDeploymentClaims(claims));
    if (!sameRelease || claims.issuedAt <= previous.claims.issuedAt ||
        claims.expiresAt <= previous.claims.expiresAt) throw failure("RENEWAL_CONFLICT");
  }

  if (Date.now() >= claims.expiresAt) throw failure("EXPIRED");
  const writeId = randomUUID();
  const conditional = previousEtag === undefined ? { "If-None-Match": "*" } : { "If-Match": previousEtag };
  const digest = createHash("sha256").update(payload).digest("hex");
  const locator = Object.freeze({ accountId, workerVersionId, key, writeId, receiptSha256: digest });
  const headers = {
    ...conditional, "Content-Type": "application/json", "x-amz-meta-write-id": writeId, "x-amz-content-sha256": digest,
  };
  let response;
  try {
    response = await request("PUT", { headers, body: payload });
  } catch { /* A request without an observed response may still have committed. */ }
  if (response) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 412) throw failure("WRITE_CONFLICT");
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      throw failure("WRITE_REJECTED");
    }
  }
  return confirmPublication(request, locator);
}

/** Reconcile a previous write using only its original identity and bytes digest. */
export async function reconcileNativeDevDeploymentReceipt({
  accountId, workerVersionId, writeId, receiptSha256, s3Credentials,
}, fetchImpl = fetch) {
  if (!matches(writeId, writeIdPattern) || !matches(receiptSha256, sha256Pattern)) throw failure("INPUT_REQUIRED");
  const { key, request } = await openDevReceiptObject({ accountId, workerVersionId, s3Credentials, fetchImpl });
  return confirmPublication(request, Object.freeze({ accountId, workerVersionId, key, writeId, receiptSha256 }));
}

async function openDevReceiptObject({ accountId, workerVersionId, s3Credentials, fetchImpl }) {
  if (!matches(accountId, accountIdPattern) || !matches(workerVersionId, workerVersionPattern)) throw failure("INPUT_REQUIRED");
  const key = `native-deployments/v1/${workerVersionId}.json`;
  const url = `https://${accountId}.r2.cloudflarestorage.com/${devBucket}/${key}`;
  const { AwsClient } = await import("aws4fetch");
  const client = new AwsClient({ ...s3Credentials, service: "s3", region: "auto", retries: 0 });
  const request = async (method, options = {}) => {
    const signed = await client.sign(url, {
      ...options, method, redirect: "manual", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const response = await fetchImpl(signed);
    if (response.url !== url || response.redirected) {
      await response.body?.cancel();
      throw failure("RESPONSE_UNCONFIRMED");
    }
    return response;
  };
  return { key, request };
}

async function confirmPublication(request, locator) {
  try {
    const current = await readCurrentReceipt(request);
    if (current.writeId === locator.writeId &&
        createHash("sha256").update(current.payload).digest("hex") === locator.receiptSha256) {
      return Object.freeze({ ...locator, etag: current.etag });
    }
  } catch { /* In-flight writes can remain invisible after a negative read. */ }
  throw Object.assign(failure("WRITE_UNCONFIRMED"), { locator });
}

async function readCurrentReceipt(request) {
  const response = await request("GET");
  const etag = response.headers.get("ETag");
  const size = Number(response.headers.get("Content-Length"));
  if (response.status !== 200 || !matches(etag, etagPattern) || !Number.isSafeInteger(size) ||
      size <= 0 || size > receiptLimit || !response.body) {
    await response.body?.cancel();
    throw failure("READ_UNCONFIRMED");
  }
  const bytes = Buffer.alloc(size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > size - offset) throw failure("READ_UNCONFIRMED");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== size) throw failure("READ_UNCONFIRMED");
    return { etag, payload: bytes, writeId: response.headers.get("x-amz-meta-write-id") };
  } catch {
    await reader.cancel().catch(() => undefined);
    throw failure("READ_UNCONFIRMED");
  } finally { reader.releaseLock(); }
}

function assertSignedReceipt(receipt, key, now) {
  const claims = receipt?.claims;
  if (claims?.version !== 1 || !matches(receipt.signature, signaturePattern) ||
      !Number.isSafeInteger(claims.issuedAt) || !Number.isSafeInteger(claims.expiresAt) ||
      claims.issuedAt > now || claims.expiresAt <= claims.issuedAt ||
      claims.expiresAt - claims.issuedAt > NATIVE_DEPLOYMENT_MAX_LIFETIME_MS ||
      !verify(null, encodeNativeDeploymentClaims(claims), key, Buffer.from(receipt.signature, "hex"))) {
    throw failure("INVALID_SIGNATURE");
  }
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function failure(reason) {
  return new Error(`NATIVE_RELEASE_R2_${reason}`);
}
