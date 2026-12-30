import type { TurnAdmissionRecord } from "@repo/persistence";
import type { LifecycleEvent } from "@repo/platform-protocol";

type Reconciliation =
  | { readonly status: "requested" }
  | { readonly status: "superseded" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };
type PersistedStopReceipt =
  | { readonly status: "interrupt_requested" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };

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
