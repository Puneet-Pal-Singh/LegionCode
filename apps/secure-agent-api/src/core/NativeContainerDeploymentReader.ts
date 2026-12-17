import { z } from "zod";
import type { Env } from "../index";
import { isQualificationEnvironment } from "../qualification/NativeBoundaryQualificationAuth";
import { NativeContainerPlacementReader } from "./NativeContainerPlacementReader";
import { encodeNativeDeploymentClaims, NATIVE_DEPLOYMENT_MAX_LIFETIME_MS } from "./NativeDeploymentWire.mjs";

const MAX_RECEIPT_BYTES = 16 * 1024;
const workerVersion = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u);
const accountOrNamespace = z.string().regex(/^[a-f0-9]{32}(?![\s\S])/u);
const application = z.string().regex(/^[A-Za-z0-9_-]{1,128}(?![\s\S])/u);
const sha256 = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const epochMs = z.number().int().positive().safe();
const imageComponent = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const imageReference = new RegExp(
  "^registry\\.cloudflare\\.com/[a-f0-9]{32}/" +
  imageComponent + "(?:/" + imageComponent + ")*@sha256:[a-f0-9]{64}(?![\\s\\S])",
  "u",
);

const claimsSchema = z.object({
  version: z.literal(1),
  workerVersionId: workerVersion,
  accountId: accountOrNamespace,
  applicationId: application,
  namespaceId: accountOrNamespace,
  imageReference: z.string().max(512).regex(imageReference),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}(?![\s\S])/u),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}(?![\s\S])/u),
  sourceReceiptSha256: sha256,
  helperSha256: sha256,
  policySha256: sha256,
  policySourceSha256: sha256,
  issuedAt: epochMs,
  expiresAt: epochMs,
}).strict().superRefine((claims, context) => {
  if (!claims.imageReference.startsWith("registry.cloudflare.com/" + claims.accountId + "/") ||
      !claims.imageReference.endsWith("@" + claims.imageDigest)) {
    context.addIssue({ code: "custom", message: "The image must match the receipt account and digest" });
  }
  if (claims.expiresAt <= claims.issuedAt || claims.expiresAt - claims.issuedAt > NATIVE_DEPLOYMENT_MAX_LIFETIME_MS) {
    context.addIssue({ code: "custom", message: "The deployment receipt lifetime is invalid" });
  }
});

const receiptSchema = z.object({
  claims: claimsSchema,
  signature: z.string().regex(/^[a-f0-9]{128}(?![\s\S])/u),
}).strict();

export type NativeContainerDeploymentEvidence = Readonly<z.infer<typeof claimsSchema>>;

type NativeDeploymentReceiptEnvironment = {
  readonly CF_VERSION_METADATA?: { readonly id?: string };
  readonly ARTIFACTS?: Pick<R2Bucket, "get">;
  readonly NATIVE_DEPLOYMENT_RECEIPT_PUBLIC_KEY?: string;
  readonly NATIVE_PLACEMENT_ACCOUNT_ID?: string;
  readonly NATIVE_PLACEMENT_APPLICATION_ID?: string;
};

/** Read-only release preconditions. The original checkout owner still proves
 * actual guest placement and physical materialization before admitting tools. */
export async function readNativeCheckoutDeployment(env: Env) {
  if (!env.NativeSandbox || isQualificationEnvironment(env)) throw unavailable();
  const placementReader = new NativeContainerPlacementReader(env);
  const deployment = await readNativeContainerDeploymentEvidence(env);
  return { deployment, placementReader };
}

/** Canonical bytes shared by the release signer and the Secure reader. */
export function nativeContainerDeploymentReceiptSigningBytes(
  input: NativeContainerDeploymentEvidence,
): Uint8Array<ArrayBuffer> {
  return encodeNativeDeploymentClaims(claimsSchema.parse(input));
}

/** Verify the release authority's claim for this Worker version. The physical
 * owner must still prove the original placement, boot and command closure. */
export async function readNativeContainerDeploymentEvidence(
  env: NativeDeploymentReceiptEnvironment,
): Promise<NativeContainerDeploymentEvidence> {
  try {
    const workerVersionId = workerVersion.parse(env.CF_VERSION_METADATA?.id);
    const accountId = accountOrNamespace.parse(env.NATIVE_PLACEMENT_ACCOUNT_ID);
    const applicationId = application.parse(env.NATIVE_PLACEMENT_APPLICATION_ID);
    const publicKey = sha256.parse(env.NATIVE_DEPLOYMENT_RECEIPT_PUBLIC_KEY);
    const key = "native-deployments/v1/" + workerVersionId + ".json";
    const object = await env.ARTIFACTS?.get(key);
    if (!object) throw unavailable();
    if (object.key !== key || !Number.isSafeInteger(object.size) ||
        object.size < 1 || object.size > MAX_RECEIPT_BYTES) {
      await object.body.cancel();
      throw unavailable();
    }
    const bytes = await readReceiptBody(object.body, object.size);
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const { claims, signature } = receiptSchema.parse(JSON.parse(json));
    if (claims.workerVersionId !== workerVersionId || claims.accountId !== accountId ||
        claims.applicationId !== applicationId) throw unavailable();
    const verifier = await crypto.subtle.importKey("raw", decodeHex(publicKey), "Ed25519", false, ["verify"]);
    if (!await crypto.subtle.verify("Ed25519", verifier, decodeHex(signature),
      nativeContainerDeploymentReceiptSigningBytes(claims))) throw unavailable();
    const now = Date.now();
    if (claims.issuedAt > now || claims.expiresAt <= now) throw unavailable();
    return Object.freeze(claims);
  } catch {
    // Never disclose protected configuration or the contents of a rejected receipt.
    throw unavailable();
  }
}

async function readReceiptBody(body: ReadableStream<Uint8Array>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(size);
  const reader = body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > size - offset) throw unavailable();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== size) throw unavailable();
    return bytes;
  } catch {
    await reader.cancel().catch(() => undefined);
    throw unavailable();
  } finally {
    reader.releaseLock();
  }
}

function decodeHex(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(value.match(/../gu)!, pair => Number.parseInt(pair, 16));
}

function unavailable(): Error {
  return new Error("NATIVE_DEPLOYMENT_RECEIPT_UNAVAILABLE");
}
