import type { SqlClient } from "@repo/persistence";
import type { R2Bucket, R2ListOptions } from "@cloudflare/workers-types";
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

  async write(client: SqlClient, scope: FailedWorkspaceScope, capture: FailedWorkspaceCapture) {
    const { key, binding } = await slot(scope);
    if (scope.checkout.status !== "active" || capture.baseCommitSha !== scope.baseCommitSha ||
        capture.baseTreeSha !== scope.checkout.startTreeId) throw unavailable();
    const capturedAt = new Date().toISOString();
    const record = envelope.parse({ version: 1, binding, capturedAt, capture });
    const body = JSON.stringify(record);
    if (encoder.encode(body).length > MAX_RUNTIME_TURN_ARTIFACT_BYTES) throw unavailable();
    const sha256 = await sha256Hex(body);
    // deleteHostedAccount locks this same row FOR UPDATE before enqueueing
    // prefix cleanup. Hold our share lock through the durable readback.
    await client.transaction(async tx => {
      const owner = await tx.query("SELECT id FROM users WHERE id = $1 FOR SHARE", [scope.userId]);
      if (owner.rowCount !== 1) throw unavailable();
      await this.putVerified(scope, record.capture, key, body, { binding, sha256, capturedAt });
    });
  }

  private async putVerified(scope: FailedWorkspaceScope, capture: FailedWorkspaceCapture,
    key: string, body: string, metadata: { binding: string; sha256: string; capturedAt: string }) {
    // A timed-out PUT can finish even after the SQL transaction ends. Only a
    // random, content-free reservation may create the key. Once cleanup removes
    // it, an outstanding evidence PUT cannot recreate it or match a new slot.
    const current = await this.bucket.put(key, crypto.randomUUID(), {
      onlyIf: { etagDoesNotMatch: "*" },
      customMetadata: { reservation: "v1" },
    }) ?? await this.bucket.head(key);
    if (!current) throw unavailable();
    if (current.customMetadata?.reservation === "v1") {
      if (!current.etag || current.uploaded.getTime() + lifetime <= Date.now()) throw unavailable();
      try {
        await this.bucket.put(key, body, {
          onlyIf: { etagMatches: current.etag },
          sha256: metadata.sha256,
          customMetadata: metadata,
        });
      } catch {
        // An interrupted response is ambiguous. Require the identical durable object.
      }
    }
    const saved = await this.read(scope);
    if (!saved || JSON.stringify(saved.capture) !== JSON.stringify(capture)) throw unavailable();
  }

  async read(scope: FailedWorkspaceScope) {
    const { key, binding } = await slot(scope);
    const object = await this.bucket.get(key);
    if (!object) return null;
    if (object.customMetadata?.reservation === "v1") {
      await object.body.cancel();
      return null;
    }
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

const progressKey = "retention/failed-workspace-v1";
const progressSchema = z.object({
  owners: z.string().min(1).optional(),
  within: z.object({ ownerHash: z.string(), cursor: z.string().min(1) }).optional(),
}).strict();

// Keep the existing account-deletion prefix. Delimit by owner so ordinary
// review objects are never paged through. Resume only after successful deletes.
export async function expireFailedWorkspaces(bucket: R2Bucket, now: number) {
  const previous = await bucket.get(progressKey);
  const progress = progressSchema.parse(previous ? await previous.json() : {});
  for (let page = 0; page < 100; page++) {
    const owners = await bucket.list({
      prefix: "edit-artifacts/", delimiter: "/", limit: 1, cursor: progress.owners,
    });
    const owner = owners.delimitedPrefixes[0];
    if (owner && /^edit-artifacts\/[^/]+\/$/.test(owner)) {
      const prefix = owner + "failed-workspace/v1/";
      // Account cleanup may have removed this owner between scheduled runs.
      const ownerHash = await sha256Hex(owner);
      const options: R2ListOptions & { include: "customMetadata"[] } = {
        prefix, limit: 1000,
        cursor: progress.within?.ownerHash === ownerHash ? progress.within.cursor : undefined,
        include: ["customMetadata"],
      };
      const files = await bucket.list(options);
      const keys = files.objects.filter(object => {
        if (!object.key.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(object.key.slice(prefix.length))) return false;
        const captured = Date.parse(object.customMetadata?.capturedAt ?? "");
        const uploaded = object.uploaded.getTime();
        return Math.min(uploaded, Number.isFinite(captured) ? captured : uploaded) + lifetime <= now;
      }).map(object => object.key);
      if (keys.length) await bucket.delete(keys);
      if (files.truncated) {
        progress.within = { ownerHash, cursor: files.cursor };
        continue;
      }
    }
    progress.within = undefined;
    progress.owners = owners.truncated ? owners.cursor : undefined;
    if (!owners.truncated) break;
  }
  if (!previous && !progress.owners && !progress.within) return;
  const saved = await bucket.put(progressKey, JSON.stringify(progress), {
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" },
  });
  if (!saved) throw new Error("Failed workspace retention progress changed");
}
