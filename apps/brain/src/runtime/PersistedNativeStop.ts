import type { TurnAdmissionRecord } from "@repo/persistence";
import type { LifecycleEvent } from "@repo/platform-protocol";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";
import type { Env } from "../types/ai";

type Reconciliation =
  | { readonly status: "requested" }
  | { readonly status: "superseded" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };
type PersistedStopReceipt =
  | { readonly status: "interrupt_requested" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };

export function unownedStopScope(current: TurnAdmissionRecord) {
  if (!current.workspaceId) throw new Error("Missing Stop workspace");
  return {
    userId: current.userId, sessionId: current.sessionId, workspaceId: current.workspaceId,
    runId: current.runId, threadId: current.threadId, turnId: current.turnId, runAttemptId: current.runAttemptId,
  };
}

/** The caller holds the run lock for a persisted Stop. The normal Stop UPDATE
 * also accepts running rows, so serialize this retry with startup claims and
 * recheck pending ownership inside the attempt lock. */
export async function retryPendingStopFence(env: Env, observed: TurnAdmissionRecord, stillCurrent: () => boolean) {
  if (observed.executionState !== "pending" || !stillCurrent()) return null;
  try {
    await withTurnAdmissionRepository(env, repository =>
      repository.withStartupLock(observed.runAttemptId, async () => {
        const current = await repository.getByTurnId(observed.turnId);
        if (!sameAdmissionIdentity(observed, current) || current.executionState !== "pending" ||
            current.harnessSelection?.selection != null || !stillCurrent()) return;
        await repository.markRecoveryRequiredForUnownedStop(unownedStopScope(current));
      }));
  } catch {
    // A lost COMMIT acknowledgement is indistinguishable from rollback here.
  }
  if (!stillCurrent()) return null;
  return withTurnAdmissionRepository(env, async repository => {
    const fenced = await repository.getByTurnId(observed.turnId);
    if (!sameAdmissionIdentity(observed, fenced) || fenced.executionState !== "recovery_required" ||
        fenced.harnessSelection?.selection != null) return null;
    const unclaimed = await repository.hasRecoveryClaim({
      turnId: fenced.turnId, runAttemptId: fenced.runAttemptId, claimId: null,
    });
    return unclaimed && stillCurrent() ? fenced : null;
  });
}

/** A timeout may have committed its private fence before Stop but lost
 * the terminal append. Confirm only that provider-free claim, never take
 * over an executor's UUID or acquire a pending admission. */
export async function confirmStartupStopFence(env: Env, observed: TurnAdmissionRecord) {
  const receipt = await withTurnAdmissionRepository(env, repository =>
    repository.claimExecution({
      ...unownedStopScope(observed),
      claimId: `settlement:${observed.runAttemptId}`,
      purpose: "confirm_no_exposure_settlement",
    }, async () => { throw new Error("Stop confirmation cannot acquire an attempt"); }));
  return receipt.status === "committed" && sameAdmissionIdentity(observed, receipt.admission) &&
    receipt.admission.executionState === "recovery_required" && receipt.admission.harnessSelection?.selection == null;
}

/** Called only AFTER the exact Stop command is durably committed. An unowned
 * attempt must be fenced before reconciling its canonical lifecycle.
 * Neither the Stop command nor its settlement proves resource closure. */
export async function acknowledgePersistedNativeStop(input: {
  readonly admission: TurnAdmissionRecord;
  readonly hasActiveOriginal: () => boolean;
  readonly requestOriginalStop: () => Promise<boolean>;
  readonly hasQueuedOrActiveExecution: () => boolean;
  readonly underRunLock: (operation: () => Promise<Reconciliation>) => Promise<Reconciliation>;
  readonly readAdmission: () => Promise<TurnAdmissionRecord | null>;
  readonly readTerminal: () => Promise<LifecycleEvent | undefined>;
  readonly markRecoveryRequired: (current: TurnAdmissionRecord) => Promise<boolean>;
  readonly interruptFenced: () => Promise<LifecycleEvent | undefined>;
  readonly reportUnresolved: () => void;
}): Promise<PersistedStopReceipt> {
  const reportUnresolved = () => {
    try { input.reportUnresolved(); }
    catch { console.warn("[run/interrupt] Persisted Stop diagnostic unavailable"); }
  };
  try {
    if (input.hasActiveOriginal() && await input.requestOriginalStop())
      return { status: "interrupt_requested" };
    // A queued startup observes Stop before any effects. Recovery can yield
    // to this command, so in that case queue settlement behind its lock.
    if (input.hasQueuedOrActiveExecution()) return { status: "interrupt_requested" };
    const observation = await input.underRunLock(async () => {
      const current = await input.readAdmission();
      if (!sameAdmissionIdentity(input.admission, current)) return { status: "superseded" };
      const terminal = await input.readTerminal();
      if (terminal) return { status: "settled", terminalEvent: terminal };
      if (input.hasActiveOriginal()) {
        if (!(await input.requestOriginalStop())) reportUnresolved();
        return { status: "requested" };
      }
      // Registry/history absence cannot prove original provider or resource
      // closure. Preserve its claim and record uncertainty in the same PG row.
      if (current.harnessSelection?.selection != null) return { status: "superseded" };
      if (await input.markRecoveryRequired(current)) {
        const fenced = await input.readAdmission();
        if (!sameAdmissionIdentity(current, fenced) || fenced.executionState !== "recovery_required" ||
            fenced.harnessSelection?.selection != null || input.hasActiveOriginal())
          return { status: "superseded" };
        const stopped = await input.interruptFenced();
        if (!stopped) reportUnresolved();
        return stopped ? { status: "settled", terminalEvent: stopped } : { status: "requested" };
      }
      const afterConflict = await input.readTerminal();
      return afterConflict
        ? { status: "settled", terminalEvent: afterConflict }
        : { status: "superseded" };
    });
    if (observation.status === "settled") return observation;
    if (observation.status === "superseded") reportUnresolved();
  } catch {
    // Downstream availability cannot invalidate the already-persisted command.
    reportUnresolved();
  }
  return { status: "interrupt_requested" };
}

function sameAdmissionIdentity(
  original: TurnAdmissionRecord,
  current: TurnAdmissionRecord | null,
): current is TurnAdmissionRecord {
  return Boolean(
    current && current.state === "admitted" &&
      current.userId === original.userId &&
      current.sessionId === original.sessionId &&
      current.clientMessageId === original.clientMessageId &&
      current.threadId === original.threadId &&
      current.turnId === original.turnId &&
      current.runAttemptId === original.runAttemptId &&
      current.runId === original.runId &&
      current.workspaceId === original.workspaceId &&
      current.revisionOfTurnId === original.revisionOfTurnId &&
      current.continuationOfTurnId === original.continuationOfTurnId &&
      current.originalPromptId === original.originalPromptId &&
      current.continuationTerminalSequence ===
        original.continuationTerminalSequence,
  );
}
