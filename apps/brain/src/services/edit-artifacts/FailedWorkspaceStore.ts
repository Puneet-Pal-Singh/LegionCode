import type { R2Bucket } from "@cloudflare/workers-types";
import { parseFailedWorkspaceCapture, type FailedWorkspaceCapture } from "../secure-execution/SecureExecutionSessionClient";
import { MAX_RUNTIME_TURN_ARTIFACT_BYTES } from "./EditArtifactObjectStore";
import type { TaskCheckout } from "@repo/platform-protocol";
import { z } from "zod";
import { sha256Hex } from "./EditArtifactStorageBackend";

const lifetime = 30 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();
const envelope = z.object({
  version: z.literal(1),
  binding: z.string().regex(/^[0-9a-f]{64}$/),
  capturedAt: z.string().datetime(),
  capture: z.unknown().transform(parseFailedWorkspaceCapture),
}).strict();

export interface FailedWorkspaceScope {
  userId: string;
  sessionId: string;
  runId: string;
  failureEventId: string;
  checkout: TaskCheckout;
  baseCommitSha: string;
}

async function slot(scope: FailedWorkspaceScope) {
  const { userId, sessionId, runId, checkout: c } = scope;
  const key = "edit-artifacts/" + encodeURIComponent(userId) + "/failed-workspace/v1/" +
    await sha256Hex(JSON.stringify([c.turnId, c.runAttemptId]));
  const binding = await sha256Hex(JSON.stringify([
    userId, sessionId, runId, c.workspaceId, c.threadId, c.turnId, c.runAttemptId,
    scope.failureEventId, c.checkoutId, c.snapshotId, c.secureSessionId, c.leaseId,
    c.sandboxId, c.generation, c.filesystemRoot, c.gitDir, c.indexFile, c.workingBranch,
    c.createdAt, scope.baseCommitSha, c.startTreeId,
  ]));
  return { key, binding };
}

function unavailable() {
  return new Error("Failed workspace evidence could not be verified");
}

export class FailedWorkspaceStore {
  constructor(private readonly bucket: R2Bucket) {}

  async write(scope: FailedWorkspaceScope, capture: FailedWorkspaceCapture) {
    const { key, binding } = await slot(scope);
    if (scope.checkout.status !== "active" || capture.baseCommitSha !== scope.baseCommitSha ||
        capture.baseTreeSha !== scope.checkout.startTreeId) throw unavailable();
    const capturedAt = new Date().toISOString();
    const record = envelope.parse({ version: 1, binding, capturedAt, capture });
    const body = JSON.stringify(record);
    if (encoder.encode(body).length > MAX_RUNTIME_TURN_ARTIFACT_BYTES) throw unavailable();
    const sha256 = await sha256Hex(body);
    try {
      await this.bucket.put(key, body, {
        onlyIf: { etagDoesNotMatch: "*" },
        sha256,
        customMetadata: { binding, sha256, capturedAt },
      });
    } catch {
      // An interrupted response is ambiguous. Require the identical durable object.
    }
    const saved = await this.read(scope);
    if (!saved || JSON.stringify(saved.capture) !== JSON.stringify(record.capture)) throw unavailable();
  }

  async read(scope: FailedWorkspaceScope) {
    const { key, binding } = await slot(scope);
    const object = await this.bucket.get(key);
    if (!object) return null;
    const metadata = object.customMetadata;
    if (object.key !== key || metadata?.binding !== binding || object.size > MAX_RUNTIME_TURN_ARTIFACT_BYTES ||
        !metadata.capturedAt || !metadata.sha256 || object.checksums.toJSON().sha256 !== metadata.sha256) throw unavailable();
    const bytes = await object.arrayBuffer();
    const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (bytes.byteLength !== object.size || await sha256Hex(body) !== metadata.sha256) throw unavailable();
    const saved = envelope.parse(JSON.parse(body));
    if (saved.binding !== binding || saved.capturedAt !== metadata.capturedAt ||
        saved.capture.baseCommitSha !== scope.baseCommitSha || saved.capture.baseTreeSha !== scope.checkout.startTreeId)
      throw unavailable();
    const expiry = Math.min(Date.parse(saved.capturedAt), object.uploaded.getTime()) + lifetime;
    if (!Number.isFinite(expiry) || expiry <= Date.now()) return null;
    return { ...saved, expiresAt: new Date(expiry).toISOString() };
  }
}

// Keep account deletion on its existing encoded owner prefix. This daily sweep
// also removes orphaned writes that never received a successful acknowledgement.
export async function expireFailedWorkspaces(bucket: R2Bucket, now: number) {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: "edit-artifacts/", cursor, limit: 1000 });
    const keys = page.objects.filter(object =>
      /^edit-artifacts\/[^/]+\/failed-workspace\/v1\/[a-f0-9]{64}$/.test(object.key) &&
      object.uploaded.getTime() + lifetime <= now).map(object => object.key);
    if (keys.length) await bucket.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
