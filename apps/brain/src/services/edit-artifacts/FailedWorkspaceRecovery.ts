import type { LifecycleEventStore } from "@repo/persistence";
import type { TaskCheckout, TurnId } from "@repo/platform-protocol";
import type { FailedWorkspaceCapture } from "../secure-execution/SecureExecutionSessionClient";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import type { Env } from "../../types/ai";
import { sameCheckout } from "../../runtime/task-workspaces/CloudCheckout";
import { readArtifactCheckout, readAuthorizedScope } from "./HostedTurnDiffReader";
import { FailedWorkspaceStore, type FailedWorkspaceScope } from "./FailedWorkspaceStore";
import { sha256Hex } from "./EditArtifactStorageBackend";

async function failureEvent(env: Env, store: LifecycleEventStore, checkout: TaskCheckout) {
  // The canonical writer rejects appends after a terminal event. Seek the
  // indexed tail, then verify that exact row through the lifecycle decoder.
  const tail = await withBrainPersistenceRepository(env, undefined, client => client,
    async client => (await client.query(
      `SELECT sequence, event_id, event_type, thread_id, run_attempt_id
         FROM canonical_lifecycle_events WHERE turn_id = $1 ORDER BY sequence DESC LIMIT 1`,
      [checkout.turnId],
    )).rows[0]);
  if (!tail || tail.event_type !== "turn.failed") return;
  const sequence = Number(tail.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1 || tail.thread_id !== checkout.threadId ||
      tail.run_attempt_id !== checkout.runAttemptId) throw new Error("Failure history identity mismatch");
  const { events } = await store.replay({
    turnId: checkout.turnId, afterSequence: sequence - 1, limit: 1, maxBytes: 12_000_000,
  });
  const event = events[0];
  if (!event || event.type !== "turn.failed" || event.eventId !== tail.event_id ||
      event.sequence !== sequence || event.turnId !== checkout.turnId ||
      event.threadId !== checkout.threadId || event.runAttemptId !== checkout.runAttemptId ||
      event.producer.kind !== "runtime_kernel" || event.producer.id !== "runtime-kernel-native")
    throw new Error("Invalid failure history");
  return event.eventId;
}

async function resolveFailure(env: Env, store: LifecycleEventStore, userId: string, turnId: TurnId,
  state: "active" | "failed"): Promise<FailedWorkspaceScope | null> {
  const authority = await readAuthorizedScope(env, userId, turnId);
  if (authority?.kind !== "admitted" || !authority.scope.workspaceId ||
      !authority.owner.settledAdmission) return null;
  const { checkout, snapshot } = await readArtifactCheckout(env, authority.scope);
  if (checkout.status !== state) return null;
  const failureEventId = await failureEvent(env, store, checkout);
  if (!failureEventId) return null;
  return { userId, sessionId: authority.owner.sessionId, runId: authority.scope.runId,
    checkout, failureEventId, baseCommitSha: snapshot.authorizedCommitId };
}

export async function retainFailedWorkspace(env: Env, store: LifecycleEventStore,
  original: Omit<FailedWorkspaceScope, "failureEventId">, capture: () => Promise<FailedWorkspaceCapture>) {
  const scope = await resolveFailure(env, store, original.userId, original.checkout.turnId, "active");
  if (!scope || scope.runId !== original.runId || scope.sessionId !== original.sessionId ||
      scope.baseCommitSha !== original.baseCommitSha || !sameCheckout(scope.checkout, original.checkout) ||
      !env.EDIT_ARTIFACTS) throw new Error("Failed workspace scope unavailable");
  const evidence = await capture();
  const storage = new FailedWorkspaceStore(env.EDIT_ARTIFACTS);
  await withBrainPersistenceRepository(env, undefined, client => client,
    client => storage.write(client, scope, evidence));
}

async function describe(edition: FailedWorkspaceCapture["editions"]["head"]) {
  return { ...edition, byteLength: new TextEncoder().encode(edition.patch).length,
    sha256: await sha256Hex(edition.patch) };
}

export type FailedWorkspaceRecovery = Pick<TaskCheckout, "workspaceId" | "threadId" | "checkoutId"> & {
  sessionId: string;
  turnId: TurnId;
  runId: string;
  runAttemptId: TaskCheckout["runAttemptId"];
  baseCommitSha: string;
  observedHeadSha: string;
  capturedAt: string;
  expiresAt: string;
  editions: Record<"head" | "index" | "worktree", Awaited<ReturnType<typeof describe>>>;
};

export async function readFailedWorkspaceRecovery(env: Env, store: LifecycleEventStore,
  userId: string, turnId: TurnId): Promise<FailedWorkspaceRecovery | null> {
  const scope = await resolveFailure(env, store, userId, turnId, "failed");
  if (!scope) return null;
  if (!env.EDIT_ARTIFACTS) throw new Error("Private workspace storage unavailable");
  const saved = await new FailedWorkspaceStore(env.EDIT_ARTIFACTS).read(scope);
  if (!saved) return null;
  const { baseCommitSha, observedHeadSha, editions } = saved.capture;
  const { workspaceId, threadId, checkoutId, runAttemptId } = scope.checkout;
  return { turnId, runId: scope.runId, sessionId: scope.sessionId, workspaceId, threadId, checkoutId, runAttemptId,
    baseCommitSha, observedHeadSha, capturedAt: saved.capturedAt, expiresAt: saved.expiresAt,
    editions: { head: await describe(editions.head), index: await describe(editions.index),
      worktree: await describe(editions.worktree) } };
}
