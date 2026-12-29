import type { R2Object } from "@cloudflare/workers-types";
import { PostgresTaskWorkspaceRepository, type LifecycleEventStore } from "@repo/persistence";
import {
  ArtifactMetadataSchema,
  ContentDigestSchema,
  RunAttemptIdSchema,
  ThreadIdSchema,
  TurnDiffPayloadSchema,
  TurnWorkspaceSnapshotSchema,
  runIdFromTurnId,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  type ArtifactMetadata,
  type LifecycleEvent,
  type TaskCheckout,
  type TurnDiffPayload,
  type TurnId,
  type TurnWorkspaceSnapshot,
} from "@repo/platform-protocol";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import { withRunRepository } from "../runs/RunPersistenceFactory";
import { withTurnAdmissionRepository } from "../turn-admissions/TurnAdmissionPersistenceFactory";
import { MAX_RUNTIME_TURN_ARTIFACT_BYTES, runtimeTurnArtifactCheckoutScope, runtimeTurnArtifactKey } from "./EditArtifactObjectStore";
import { sha256Hex } from "./EditArtifactStorageBackend";

export const HOSTED_TURN_DIFF_OWNER_HEADER = "x-legioncode-turn-diff-owner";

const PAGE_SIZE = 128;
const MAX_PAGES = 128;
const MAX_PAGE_BYTES = 12_000_000;

export async function readAuthorizedScope(env: Env, userId: string, turnId: TurnId) {
  const runId = runIdFromTurnId(turnId);
  const run = await withRunRepository(env, (repository) => repository.getRun(runId, userId));
  if (!run || run.id !== runId || run.userId !== userId) return null;
  const admission = await withTurnAdmissionRepository(env, (repository) => repository.getByTurnId(turnId));
  if (!admission) return { kind: "pre_admission" as const };
  if (
    admission.state !== "admitted" ||
    admission.userId !== userId || admission.runId !== runId ||
    admission.turnId !== turnId || admission.sessionId !== run.sessionId ||
    admission.workspaceId !== run.workspaceId
  ) return null;

  // Field order is part of the #873 writer's deterministic identity.
  return {
    kind: "admitted" as const,
    owner: {
      userId: run.userId,
      workspaceId: run.workspaceId,
      sessionId: run.sessionId,
      settledAdmission: admission.executionState === "settled",
      completedRun: run.status === "completed",
      failedRun: run.status === "failed",
    },
    scope: {
      userId: userIdFromExternalId(run.userId),
      workspaceId: run.workspaceId === null ? null : workspaceIdFromExternalId(run.workspaceId),
      threadId: ThreadIdSchema.parse(admission.threadId),
      runId,
      turnId,
      runAttemptId: RunAttemptIdSchema.parse(admission.runAttemptId),
    },
  };
}

type AuthorizedScope = Extract<
  Awaited<ReturnType<typeof readAuthorizedScope>>,
  { kind: "admitted" }
>["scope"];

interface SnapshotCapture {
  readonly snapshot: TurnWorkspaceSnapshot;
  readonly artifact: ArtifactMetadata;
}

type CapturedSnapshots = Readonly<Record<TurnWorkspaceSnapshot["phase"], SnapshotCapture>>;
type AdmittedAuthority = Extract<Awaited<ReturnType<typeof readAuthorizedScope>>, { kind: "admitted" }>;

interface PublicationRequest {
  readonly sessionId: string;
  readonly artifactId?: string;
  readonly artifactSha256: string;
  readonly lookupOnly?: true;
}

interface VerifiedPublicationArtifact {
  readonly diff: TurnDiffPayload;
  readonly artifactId: string;
  readonly artifactSha256: string;
  readonly startTree: string;
  readonly terminalTree: string;
  readonly expectedOld: string;
  readonly admittedWorkspaceId: string;
  readonly checkout: Extract<TaskCheckout, { status: "settled" }>;
  readonly publicationSource?: {
    readonly owner: string;
    readonly name: string;
    readonly baseBranch: string;
    readonly baseSha: string;
    readonly authorizationContextDigest: string;
  };
}

const NATIVE_START_EVENTS = ["turn.queued", "turn.started", "run_attempt.started"];

export async function readLatestTurnDiff(
  env: Env,
  store: LifecycleEventStore,
  userId: string,
  turnId: TurnId,
): Promise<{ diff: TurnDiffPayload | null } | null> {
  const result = await readTurnArtifact(env, store, userId, turnId);
  return result && { diff: result.diff };
}

export async function readVerifiedHostedPublicationArtifact(
  env: Env,
  store: LifecycleEventStore,
  userId: string,
  turnId: TurnId,
  publication: PublicationRequest,
): Promise<VerifiedPublicationArtifact> {
  const result = await readTurnArtifact(env, store, userId, turnId, publication);
  if (!result?.publication || result.publication.artifactSha256 !== publication.artifactSha256) throw unavailable();
  return result.publication;
}

async function readTurnArtifact(
  env: Env,
  store: LifecycleEventStore,
  userId: string,
  turnId: TurnId,
  publication?: PublicationRequest,
): Promise<{ diff: TurnDiffPayload | null; publication?: VerifiedPublicationArtifact } | null> {
  const authority = await readAuthorizedScope(env, userId, turnId);
  if (publication && (authority?.kind !== "admitted" || !authority.owner.settledAdmission ||
    (!publication.lookupOnly && !authority.owner.completedRun) ||
    authority.owner.sessionId !== publication.sessionId)) throw unavailable();
  if (!authority) return null;

  const scope = authority.kind === "admitted" ? authority.scope : null;
  const diffId = scope ? await artifactId(scope, "turn_diff") : null;
  if (publication?.artifactId !== undefined && publication.artifactId !== diffId) throw unavailable();
  let legacyIdentity: Pick<LifecycleEvent, "threadId" | "runAttemptId"> | undefined;
  const captures: Partial<Record<TurnWorkspaceSnapshot["phase"], SnapshotCapture>> = {};
  let selected: {
    diff: TurnDiffPayload;
    captures?: CapturedSnapshots;
    artifact?: ArtifactMetadata;
  } | undefined;
  let cursor = 0;
  let checkedPendingTail = false;
  let completed = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const replay = await store.replay({
      turnId,
      afterSequence: cursor || null,
      limit: PAGE_SIZE,
      maxBytes: MAX_PAGE_BYTES,
    });
    if (!replay.events.length) {
      if (replay.nextSequence !== null) throw unavailable();
      if (publication && (!completed || !selected?.artifact || !selected.captures)) throw unavailable();
      if (!selected) return { diff: null };
      if (!scope) {
        // A new admission may have appeared while replay was in flight.
        const admission = await withTurnAdmissionRepository(env, (repository) => repository.getByTurnId(turnId));
        if (admission) throw unavailable();
        return { diff: selected.diff };
      }
      if (selected.artifact && selected.captures) {
        return await readArtifact(env, scope, selected.diff, selected.artifact, selected.captures,
          publication && authority.kind === "admitted" ? authority.owner : undefined);
      }
      if (!selected.captures) return { diff: selected.diff };
      // The writer appends the diff and its reference separately.
      // Recheck the same tail once, then withhold the diff until the ref exists.
      if (checkedPendingTail) throw unavailable();
      checkedPendingTail = true;
      continue;
    }
    for (const event of replay.events) {
      if (event.turnId !== turnId || event.sequence !== cursor + 1) {
        throw unavailable();
      }
      cursor = event.sequence;
      if (scope) {
        if (event.threadId !== scope.threadId) throw unavailable();
        if (event.runAttemptId !== scope.runAttemptId) continue;
      } else {
        // Before admissions, the native writer put the server-routed turn
        // under its run and sealed one thread/attempt in the opening events.
        legacyIdentity ??= event;
        if (
          event.threadId !== legacyIdentity.threadId || event.runAttemptId !== legacyIdentity.runAttemptId ||
          event.producer.kind !== "runtime_kernel" || event.producer.id !== "runtime-kernel-native" ||
          (cursor <= NATIVE_START_EVENTS.length && event.type !== NATIVE_START_EVENTS[cursor - 1])
        ) throw unavailable();
      }

      if (publication && (event.type === "turn.completed" || event.type === "turn.failed" ||
          event.type === "turn.interrupted")) {
        if (completed || event.type !== "turn.completed" || !selected?.artifact ||
            event.producer.kind !== "runtime_kernel" || event.producer.id !== "runtime-kernel-native")
          throw unavailable();
        completed = true;
        continue;
      }
      const trustedPublicationEvent = !completed && event.producer.kind === "runtime_kernel" &&
        event.producer.id === "runtime-kernel-native";

      if (event.type === "workspace.snapshot_captured") {
        const capture = record(event.payload.snapshot);
        const artifact = record(capture?.artifact);
        if (artifact && ("payloadRef" in artifact || "artifactId" in artifact)) {
          if (!scope || (publication && !trustedPublicationEvent)) throw unavailable();
          const snapshot = TurnWorkspaceSnapshotSchema.parse(capture?.snapshot);
          const role = snapshot.phase === "start" ? "snapshot_start" : "snapshot_terminal";
          const marker = validateArtifact(artifact, scope, await artifactId(scope, role), role);
          const serialized = JSON.stringify(snapshot);
          if (
            snapshot.turnId !== turnId || snapshot.snapshotKey !== turnId ||
            marker.createdAt !== snapshot.capturedAt || marker.changedFiles.length !== 0 ||
            marker.payloadRef.sizeBytes !== new TextEncoder().encode(serialized).byteLength ||
            marker.payloadRef.sha256 !== await sha256Hex(serialized)
          ) {
            throw unavailable();
          }
          const current = captures[snapshot.phase];
          if (current && (
            JSON.stringify(current.snapshot) !== JSON.stringify(snapshot) ||
            JSON.stringify(current.artifact) !== JSON.stringify(marker)
          )) throw unavailable();
          captures[snapshot.phase] = { snapshot, artifact: marker };
        }
      }
      if (event.type === "turn.diff_updated") {
        if ((selected?.captures && !selected.artifact) || (publication && !trustedPublicationEvent)) throw unavailable();
        const diff = TurnDiffPayloadSchema.parse(event.payload.diff);
        if (diff.turnId !== turnId) throw unavailable();
        const { start, terminal } = captures;
        if (start || terminal) {
          if (!start || !terminal ||
              JSON.stringify(start.snapshot) !== JSON.stringify(diff.startSnapshot) ||
              JSON.stringify(terminal.snapshot) !== JSON.stringify(diff.terminalSnapshot)) throw unavailable();
          selected = { diff, captures: { start, terminal } };
        } else {
          selected = { diff };
        }
      }
      if (event.type === "artifact.created") {
        const artifact = record(event.payload.artifact);
        if (artifact && (
          (diffId !== null && artifact.artifactId === diffId) ||
          record(artifact.metadata)?.role === "turn_diff" ||
          (event.itemId === undefined && (artifact.kind === "diff" || (!scope && "payloadRef" in artifact)))
        )) {
          if (!scope || !diffId || !selected?.captures || selected.artifact || event.itemId !== undefined ||
              (publication && !trustedPublicationEvent)) throw unavailable();
          selected.artifact = validateArtifact(artifact, scope, diffId, "turn_diff");
        }
      }
    }
    if (replay.nextSequence !== cursor) throw unavailable();
  }
  throw unavailable();
}

type ArtifactRole = "turn_diff" | "snapshot_start" | "snapshot_terminal";

async function artifactId(scope: AuthorizedScope, role: ArtifactRole) {
  return `art_${await sha256Hex(JSON.stringify([scope, role]))}`;
}

function validateArtifact(
  candidate: unknown,
  scope: AuthorizedScope,
  id: string,
  role: ArtifactRole,
): ArtifactMetadata {
  const artifact = ArtifactMetadataSchema.parse(candidate);
  const ref = artifact.payloadRef;
  if (
    scope.workspaceId === null ||
    artifact.artifactId !== id || artifact.kind !== (role === "turn_diff" ? "diff" : "workspace_snapshot") ||
    artifact.runId !== scope.runId || artifact.workspaceId !== scope.workspaceId || artifact.threadId !== scope.threadId ||
    artifact.itemId !== null || artifact.eventSequence !== 0 || artifact.metadata.role !== role ||
    artifact.metadata.turnId !== scope.turnId || artifact.metadata.runAttemptId !== scope.runAttemptId ||
    ref.backend !== "r2" || ref.objectKey !== runtimeTurnArtifactKey(id) || ref.uri !== null ||
    ref.contentType !== "application/json" || ref.sizeBytes <= 0 || ref.sizeBytes > MAX_RUNTIME_TURN_ARTIFACT_BYTES
  ) throw unavailable();
  return artifact;
}

export function readArtifactCheckout(env: Env, scope: AuthorizedScope) {
  return withBrainPersistenceRepository(
    env,
    env.AUTH_TASK_WORKSPACE_REPOSITORY,
    (client) => new PostgresTaskWorkspaceRepository(client),
    async (repository) => {
      const checkout = await repository.getByRunAttemptId(scope.runAttemptId);
      if (!checkout || checkout.workspaceId !== scope.workspaceId || checkout.threadId !== scope.threadId ||
          checkout.turnId !== scope.turnId || checkout.runAttemptId !== scope.runAttemptId) throw unavailable();
      const snapshot = await repository.getBySnapshotId(checkout.snapshotId);
      if (!snapshot || snapshot.snapshotId !== checkout.snapshotId || snapshot.workspaceId !== checkout.workspaceId ||
          snapshot.authorizedTreeId !== checkout.startTreeId || snapshot.repository.provider !== "github" ||
          snapshot.provenance.kind !== "authorized_repository" || snapshot.provenance.authorizedByUserId !== scope.userId)
        throw unavailable();
      return { checkout, snapshot, provenance: snapshot.provenance };
    },
  );
}

async function readArtifact(
  env: Env,
  scope: AuthorizedScope,
  frozen: TurnDiffPayload,
  artifact: ArtifactMetadata,
  captures: CapturedSnapshots,
  publicationOwner?: AdmittedAuthority["owner"],
): Promise<{ diff: TurnDiffPayload; publication?: VerifiedPublicationArtifact }> {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw unavailable();
  const { checkout: original, snapshot, provenance } = await readArtifactCheckout(env, scope);
  const [startObject, terminalObject] = await Promise.all([
    bucket.head(runtimeTurnArtifactKey(captures.start.artifact.artifactId)),
    bucket.head(runtimeTurnArtifactKey(captures.terminal.artifact.artifactId)),
  ]);
  const checkoutGeneration = startObject?.customMetadata?.checkoutGeneration;
  const scopeSha256 = startObject?.customMetadata?.scopeSha256;
  // A historical artifact can remain readable after a legacy lease replacement.
  // Matching this recorded binding grants no authority to borrow the newer lease.
  if (!checkoutGeneration || !/^(0|[1-9][0-9]*)$/u.test(checkoutGeneration) ||
      !Number.isSafeInteger(Number(checkoutGeneration)) || Number(checkoutGeneration) > original.generation ||
      !scopeSha256 || !ContentDigestSchema.safeParse(scopeSha256).success) throw unavailable();
  let publication: VerifiedPublicationArtifact | undefined;
  if (publicationOwner) {
    const repoOwner = snapshot.repository.owner?.toLowerCase();
    const repoName = snapshot.repository.name.toLowerCase();
    if (!repoOwner || !/^[a-z0-9][a-z0-9-]{0,38}$/u.test(repoOwner) ||
        !/^[a-z0-9_.-]{1,100}$/u.test(repoName) || repoName === "." || repoName === ".." ||
        !publicationOwner.workspaceId || original.status !== "settled" || !original.settledAt ||
        checkoutGeneration !== String(original.generation) ||
        frozen.startSnapshot.treeId !== snapshot.authorizedTreeId ||
        frozen.startSnapshot.headSha !== snapshot.authorizedCommitId ||
        frozen.terminalSnapshot.headSha !== snapshot.authorizedCommitId ||
        frozen.terminalSnapshot.treeId === snapshot.authorizedTreeId || !frozen.files.length) throw unavailable();
    const currentScope = runtimeTurnArtifactCheckoutScope({
      ...publicationOwner,
      workspaceId: publicationOwner.workspaceId,
      repoOwner,
      repoName,
      repoUrl: `https://github.com/${repoOwner}/${repoName}`,
    }, snapshot.authorizedCommitId, original);
    if (scopeSha256 !== await sha256Hex(currentScope)) throw unavailable();
    publication = {
      diff: frozen,
      artifactId: artifact.artifactId,
      artifactSha256: artifact.payloadRef.sha256,
      startTree: frozen.startSnapshot.treeId,
      terminalTree: frozen.terminalSnapshot.treeId,
      expectedOld: snapshot.authorizedCommitId,
      admittedWorkspaceId: publicationOwner.workspaceId,
      checkout: original,
      ...(provenance.resolvedRef === `refs/heads/${provenance.requestedRef}` ? {
        publicationSource: {
          owner: repoOwner,
          name: repoName,
          baseBranch: provenance.requestedRef,
          baseSha: snapshot.authorizedCommitId,
          authorizationContextDigest: provenance.authorizationContextDigest,
        },
      } : {}),
    };
  }
  const metadata = { ...scope, checkoutId: original.checkoutId, checkoutGeneration, scopeSha256 };
  if (!matchesArtifactObject(startObject, captures.start.artifact, "snapshot_start", metadata) ||
      !matchesArtifactObject(terminalObject, captures.terminal.artifact, "snapshot_terminal", metadata)) throw unavailable();

  const ref = artifact.payloadRef;
  const key = runtimeTurnArtifactKey(artifact.artifactId);
  const object = await bucket.get(key);
  if (!object) throw unavailable();
  if (!matchesArtifactObject(object, artifact, "turn_diff", metadata)) {
    await object.body.cancel();
    throw unavailable();
  }

  const bytes = new Uint8Array(ref.sizeBytes);
  const reader = object.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > bytes.byteLength - offset) {
        await reader.cancel();
        throw unavailable();
      }
      bytes.set(part.value, offset);
      offset += part.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== ref.sizeBytes) throw unavailable();

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (sha256 !== ref.sha256) throw unavailable();

  const payload: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const diff = TurnDiffPayloadSchema.parse(payload);
  if (
    JSON.stringify(diff) !== JSON.stringify(frozen) ||
    JSON.stringify(artifact.changedFiles) !== JSON.stringify(frozen.files) ||
    artifact.createdAt !== frozen.terminalSnapshot.capturedAt ||
    diff.startSnapshot.phase !== "start" || diff.terminalSnapshot.phase !== "terminal" ||
    diff.startSnapshot.snapshotKey !== scope.turnId || diff.terminalSnapshot.snapshotKey !== scope.turnId
  ) throw unavailable();
  return { diff, publication };
}

function matchesArtifactObject(
  object: R2Object | null,
  artifact: ArtifactMetadata,
  role: ArtifactRole,
  checkoutMetadata: Record<string, string | null>,
): boolean {
  const ref = artifact.payloadRef;
  const metadata = { ...checkoutMetadata, artifactId: artifact.artifactId, role, sha256: ref.sha256 };
  return !!object && object.key === ref.objectKey && object.size === ref.sizeBytes &&
    object.httpMetadata?.contentType === ref.contentType &&
    Object.entries(metadata).every(([name, value]) => object.customMetadata?.[name] === value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function unavailable(): Error {
  return new Error("Saved turn diff evidence is unavailable");
}
