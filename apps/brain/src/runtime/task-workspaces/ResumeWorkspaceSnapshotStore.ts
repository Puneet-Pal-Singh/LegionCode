import type { R2Bucket, R2ObjectBody } from "@cloudflare/workers-types";
import {
  ResumeWorkspaceSnapshotRefSchema,
  type ResumeWorkspaceSnapshotRef,
} from "@repo/platform-protocol";

const MAX_SNAPSHOT_BYTES = 5_000_000;
export { ResumeWorkspaceSnapshotRefSchema, type ResumeWorkspaceSnapshotRef };

export class ResumeWorkspaceSnapshotStore {
  constructor(private readonly bucket: R2Bucket) {}

  async write(input: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly threadId: string;
    readonly sourceRunId: string;
    readonly sourceTurnId: string;
    readonly sourceRunAttemptId: string;
    readonly baseSnapshotId: string;
    readonly baseCommitSha: string;
    readonly terminalTreeSha: string;
    readonly patch: string;
  }): Promise<ResumeWorkspaceSnapshotRef> {
    if (input.patch.length > MAX_SNAPSHOT_BYTES) {
      throw new Error("Workspace snapshot exceeds the artifact size limit");
    }
    const bytes = new TextEncoder().encode(input.patch);
    if (bytes.byteLength > MAX_SNAPSHOT_BYTES) {
      throw new Error("Workspace snapshot exceeds the artifact size limit");
    }
    const digest = await sha256Hex(bytes);
    const artifactId = `art_${(await sha256Hex(
      new TextEncoder().encode(
        `${input.sourceRunId}\0${input.sourceTurnId}\0${input.sourceRunAttemptId}`,
      ),
    )).slice(0, 48)}`;
    const payloadObjectKey = snapshotObjectKey({
      userId: input.userId,
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      sourceRunId: input.sourceRunId,
      sourceTurnId: input.sourceTurnId,
      sourceRunAttemptId: input.sourceRunAttemptId,
      artifactId,
    });
    const ref = ResumeWorkspaceSnapshotRefSchema.parse({
      schemaVersion: 1,
      artifactId,
      payloadObjectKey,
      userId: input.userId,
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      sourceRunId: input.sourceRunId,
      sourceTurnId: input.sourceTurnId,
      sourceRunAttemptId: input.sourceRunAttemptId,
      baseSnapshotId: input.baseSnapshotId,
      baseCommitSha: input.baseCommitSha,
      terminalTreeSha: input.terminalTreeSha,
      patchSha256: digest,
      byteLength: bytes.byteLength,
    });
    const key = objectKey(ref);
    const existing = await this.bucket.get(key);
    if (existing) {
      await this.assertObjectMatches(existing, ref);
      return ref;
    }
    try {
      await this.bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        customMetadata: {
          schemaVersion: String(ref.schemaVersion),
          artifactId: ref.artifactId,
          payloadObjectKey: ref.payloadObjectKey,
          userId: ref.userId,
          workspaceId: ref.workspaceId,
          threadId: ref.threadId,
          sourceRunId: ref.sourceRunId,
          sourceTurnId: ref.sourceTurnId,
          sourceRunAttemptId: ref.sourceRunAttemptId,
          baseSnapshotId: ref.baseSnapshotId,
          baseCommitSha: ref.baseCommitSha,
          terminalTreeSha: ref.terminalTreeSha,
          patchSha256: ref.patchSha256,
          byteLength: String(ref.byteLength),
        },
      });
    } catch {
      // A failed reply can follow a committed write. Read the same slot once.
    }
    const persisted = await this.bucket.get(key);
    if (!persisted) throw new Error("Workspace snapshot artifact is missing after write");
    await this.assertObjectMatches(persisted, ref);
    return ref;
  }

  async read(
    rawRef: ResumeWorkspaceSnapshotRef,
    scope: {
      readonly userId: string;
      readonly workspaceId: string;
      readonly threadId: string;
    },
  ): Promise<string> {
    const ref = ResumeWorkspaceSnapshotRefSchema.parse(rawRef);
    if (
      ref.userId !== scope.userId ||
      ref.workspaceId !== scope.workspaceId ||
      ref.threadId !== scope.threadId
    ) {
      throw new Error("Workspace snapshot access scope does not match");
    }
    const object = await this.bucket.get(objectKey(ref));
    if (!object) throw new Error("Workspace snapshot artifact is missing");
    const bytes = await this.assertObjectMatches(object, ref);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  private async assertObjectMatches(
    object: R2ObjectBody,
    ref: ResumeWorkspaceSnapshotRef,
  ): Promise<Uint8Array> {
    const metadata = object.customMetadata ?? {};
    if (
      metadata.schemaVersion !== String(ref.schemaVersion) ||
      metadata.artifactId !== ref.artifactId ||
      metadata.payloadObjectKey !== ref.payloadObjectKey ||
      metadata.userId !== ref.userId ||
      metadata.workspaceId !== ref.workspaceId ||
      metadata.threadId !== ref.threadId ||
      metadata.sourceRunId !== ref.sourceRunId ||
      metadata.sourceTurnId !== ref.sourceTurnId ||
      metadata.sourceRunAttemptId !== ref.sourceRunAttemptId ||
      metadata.baseSnapshotId !== ref.baseSnapshotId ||
      metadata.baseCommitSha !== ref.baseCommitSha ||
      metadata.terminalTreeSha !== ref.terminalTreeSha ||
      metadata.patchSha256 !== ref.patchSha256 ||
      metadata.byteLength !== String(ref.byteLength)
    ) {
      await object.body.cancel().catch(() => undefined);
      throw new Error("Workspace snapshot artifact metadata did not match");
    }
    if (object.size !== ref.byteLength) {
      await object.body.cancel().catch(() => undefined);
      throw new Error("Workspace snapshot artifact failed integrity validation");
    }
    const bytes = new Uint8Array(ref.byteLength);
    const reader = object.body.getReader();
    let offset = 0;
    let reachedEnd = false;
    try {
      while (!reachedEnd) {
        const chunk = await reader.read();
        if (chunk.done) {
          reachedEnd = true;
          break;
        }
        if (
          !(chunk.value instanceof Uint8Array) ||
          chunk.value.byteLength > bytes.byteLength - offset
        ) {
          throw new Error("Workspace snapshot artifact failed integrity validation");
        }
        bytes.set(chunk.value, offset);
        offset += chunk.value.byteLength;
      }
    } finally {
      if (!reachedEnd) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (offset !== ref.byteLength || (await sha256Hex(bytes)) !== ref.patchSha256) {
      throw new Error("Workspace snapshot artifact failed integrity validation");
    }
    return bytes;
  }
}

function objectKey(ref: ResumeWorkspaceSnapshotRef): string {
  if (ref.payloadObjectKey !== snapshotObjectKey(ref)) {
    throw new Error("Workspace snapshot object key does not match its scope");
  }
  return ref.payloadObjectKey;
}

function snapshotObjectKey(input: {
  readonly userId: string;
  readonly workspaceId: string;
  readonly threadId: string;
  readonly sourceRunId: string;
  readonly sourceTurnId: string;
  readonly sourceRunAttemptId: string;
  readonly artifactId: string;
}): string {
  return [
    "resume-workspace-snapshots",
    encodePathSegment(input.userId),
    encodePathSegment(input.workspaceId),
    encodePathSegment(input.threadId),
    encodePathSegment(input.sourceRunId),
    encodePathSegment(input.sourceTurnId),
    encodePathSegment(input.sourceRunAttemptId),
    input.artifactId,
    "workspace.patch",
  ].join("/");
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value.trim());
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const content = new Uint8Array(bytes.byteLength);
  content.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", content.buffer);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
