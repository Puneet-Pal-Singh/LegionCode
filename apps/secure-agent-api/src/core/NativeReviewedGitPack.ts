import { Buffer } from "node:buffer";
import {
  MAX_NATIVE_REVIEWED_PACK_BYTES,
  readVerifiedNativeReviewedPack,
  type NativeArtifactGitReceipt,
  type NativeReviewedPackReference,
} from "@repo/worker-protocol/private/native-checkout-bootstrap";

export const NATIVE_REVIEWED_PACK_PREFIX = "native-reviewed-git-packs/";

/** The caller still owns the original candidate operation. Only its committed
 * receipt can make this otherwise private, unreferenced object publishable. */
export async function retainNativeReviewedGitPack(
  bucket: Pick<R2Bucket, "put" | "get">,
  input: {
    operationId: string; artifactSha256: string; commitSha: string; parentSha: string;
    encoded: string; expiresAt: number;
  },
): Promise<NativeReviewedPackReference | undefined> {
  if (input.encoded.length > Math.ceil(MAX_NATIVE_REVIEWED_PACK_BYTES / 3) * 4) return;
  const decoded = Buffer.from(input.encoded, "base64");
  if (decoded.length < 32 || decoded.length > MAX_NATIVE_REVIEWED_PACK_BYTES ||
      decoded.toString("base64") !== input.encoded || !decoded.subarray(0, 4).equals(Buffer.from("PACK")))
    return;
  const version = decoded.readUInt32BE(4);
  if ((version !== 2 && version !== 3) || decoded.readUInt32BE(8) === 0) return;
  const trailerBytes = input.commitSha.length / 2;
  if ((trailerBytes !== 20 && trailerBytes !== 32) || decoded.length <= 12 + trailerBytes) return;
  const pack = Uint8Array.from(decoded);
  const trailer = await crypto.subtle.digest(trailerBytes === 20 ? "SHA-1" : "SHA-256", pack.subarray(0, -trailerBytes));
  if (!Buffer.from(trailer).equals(decoded.subarray(-trailerBytes))) return;
  const digest = await crypto.subtle.digest("SHA-256", pack);
  const sha256 = Buffer.from(digest).toString("hex");
  const key = reviewedPackKey(input.operationId, sha256);
  const metadata = {
    sha256, artifactSha256: input.artifactSha256, commitSha: input.commitSha, parentSha: input.parentSha,
  };
  if (input.expiresAt <= Date.now()) return;
  const stored = await bucket.put(key, pack, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    sha256: digest,
    httpMetadata: { contentType: "application/x-git-packed-objects" },
    customMetadata: metadata,
  });
  const matches = (object: R2Object) => object.key === key && object.size === pack.byteLength &&
    Object.entries(metadata).every(([field, value]) => object.customMetadata?.[field] === value);
  if (stored) {
    if (!matches(stored)) return;
  } else {
    const existing = await bucket.get(key);
    if (!existing) return;
    if (!matches(existing)) {
      await existing.body.cancel();
      return;
    }
    await readVerifiedNativeReviewedPack(existing.body, { sha256, byteLength: pack.byteLength });
  }
  return { sha256, byteLength: pack.byteLength };
}

/** Only an already verified, committed receipt may address the private data. */
export async function readRetainedNativeReviewedGitPack(
  bucket: Pick<R2Bucket, "get">,
  receipt: NativeArtifactGitReceipt,
) {
  const expected = receipt.reviewedPack;
  if (receipt.outcome !== "committed" || !expected) return null;
  const key = reviewedPackKey(receipt.operationId, expected.sha256);
  const object = await bucket.get(key);
  if (!object) return null;
  const metadata = object.customMetadata;
  if (object.key !== key || object.size !== expected.byteLength || metadata?.sha256 !== expected.sha256 ||
      metadata.artifactSha256 !== receipt.artifactSha256 || metadata.commitSha !== receipt.candidateSha ||
      metadata.parentSha !== receipt.expectedOld) {
    await object.body.cancel();
    return null;
  }
  return await readVerifiedNativeReviewedPack(object.body, expected);
}

function reviewedPackKey(operationId: string, sha256: string): string {
  return `${NATIVE_REVIEWED_PACK_PREFIX}${operationId}/${sha256}`;
}
