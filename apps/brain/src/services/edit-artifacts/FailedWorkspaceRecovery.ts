import type { LifecycleEventStore } from "@repo/persistence";
import type { TaskCheckout, TurnId } from "@repo/platform-protocol";
import type { FailedWorkspaceCapture } from "../secure-execution/SecureExecutionSessionClient";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import type { Env } from "../../types/ai";
import { sameCheckout } from "../../runtime/task-workspaces/CloudCheckout";
import { readArtifactCheckout, readAuthorizedScope } from "./HostedTurnDiffReader";
import { FailedWorkspaceStore, type FailedWorkspaceScope } from "./FailedWorkspaceStore";
import { sha256Hex } from "./EditArtifactStorageBackend";

async function failureEvent(store: LifecycleEventStore, checkout: TaskCheckout) {
  let sequence = 0;
  let failure: string | undefined;
  for (let page = 0; page < 128; page++) {
    const { events } = await store.replay({
      turnId: checkout.turnId, afterSequence: sequence || null, limit: 128, maxBytes: 12_000_000,
    });
    if (!events.length) return failure;
    for (const event of events) {
      sequence += 1;
      if (event.sequence !== sequence || event.turnId !== checkout.turnId ||
          event.threadId !== checkout.threadId || event.runAttemptId !== checkout.runAttemptId)
        throw new Error("Failure history identity mismatch");
      if (event.type === "turn.completed" || event.type === "turn.interrupted") return;
      if (event.type === "turn.failed") {
        if (failure || event.producer.kind !== "runtime_kernel" || event.producer.id !== "runtime-kernel-native")
          throw new Error("Invalid failure history");
        failure = event.eventId;
      }
    }
  }
  throw new Error("Failure history exceeded the replay limit");
}

async function resolveFailure(env: Env, store: LifecycleEventStore, userId: string, turnId: TurnId,
  state: "active" | "failed"): Promise<FailedWorkspaceScope | null> {
  const authority = await readAuthorizedScope(env, userId, turnId);
  if (authority?.kind !== "admitted" || !authority.scope.workspaceId ||
      (state === "failed" && (!authority.owner.settledAdmission || !authority.owner.failedRun))) return null;
  const { checkout, snapshot } = await readArtifactCheckout(env, authority.scope);
  if (checkout.status !== state) return null;
  const failureEventId = await failureEvent(store, checkout);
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
