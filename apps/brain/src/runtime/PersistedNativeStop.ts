import type { TurnAdmissionRecord } from "@repo/persistence";
import type { LifecycleEvent } from "@repo/platform-protocol";

type Reconciliation =
  | { readonly status: "requested" }
  | { readonly status: "superseded" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };
type PersistedStopReceipt =
  | { readonly status: "interrupt_requested" }
  | { readonly status: "settled"; readonly terminalEvent: LifecycleEvent };

interface FencedStopTarget {
  readonly hasActiveOriginal: () => boolean;
  readonly readAdmission: () => Promise<TurnAdmissionRecord | null>;
  readonly interruptFenced: () => Promise<LifecycleEvent | undefined>;
  readonly reportUnresolved: () => void;
}

function reportUnresolved(target: FencedStopTarget): void {
  try { target.reportUnresolved(); }
  catch { console.warn("[run/interrupt] Persisted Stop diagnostic unavailable"); }
}

/** The caller holds the run lock. Recheck the durable fence even when a
 * previous activation acquired it but stopped before the terminal append. */
export async function reconcileFencedNativeStop(
  admission: TurnAdmissionRecord,
  target: FencedStopTarget,
): Promise<Reconciliation> {
  try {
    const fenced = await target.readAdmission();
    if (!sameAdmissionIdentity(admission, fenced) || fenced.executionState !== "recovery_required" ||
        fenced.harnessSelection?.selection != null || target.hasActiveOriginal())
      return { status: "superseded" };
    const stopped = await target.interruptFenced();
    if (stopped) return { status: "settled", terminalEvent: stopped };
  } catch {
    // An unavailable store or incompatible history must leave replay accessible.
  }
  reportUnresolved(target);
  return { status: "requested" };
}

/** Called only AFTER the exact Stop command is durably committed. An unowned
 * attempt must be fenced before reconciling its canonical lifecycle.
 * Neither the Stop command nor its settlement proves resource closure. */
export async function acknowledgePersistedNativeStop(input: FencedStopTarget & {
  readonly admission: TurnAdmissionRecord;
  readonly requestOriginalStop: () => Promise<boolean>;
  readonly hasQueuedOrActiveRun: () => boolean;
  readonly underRunLock: (operation: () => Promise<Reconciliation>) => Promise<Reconciliation>;
  readonly readTerminal: () => Promise<LifecycleEvent | undefined>;
  readonly markRecoveryRequired: (current: TurnAdmissionRecord) => Promise<boolean>;
}): Promise<PersistedStopReceipt> {
  try {
    if (input.hasActiveOriginal() && await input.requestOriginalStop())
      return { status: "interrupt_requested" };
    // The actual queued startup observes the saved Stop before any effects.
    if (input.hasQueuedOrActiveRun()) return { status: "interrupt_requested" };
    const observation = await input.underRunLock(async () => {
      const current = await input.readAdmission();
      if (!sameAdmissionIdentity(input.admission, current)) return { status: "superseded" };
      const terminal = await input.readTerminal();
      if (terminal) return { status: "settled", terminalEvent: terminal };
      if (input.hasActiveOriginal()) {
        if (!(await input.requestOriginalStop())) reportUnresolved(input);
        return { status: "requested" };
      }
      // Registry/history absence cannot prove original provider or resource
      // closure. Preserve its claim and record uncertainty in the same PG row.
      if (current.harnessSelection?.selection != null) return { status: "superseded" };
      if (await input.markRecoveryRequired(current)) {
        return reconcileFencedNativeStop(current, input);
      }
      const afterConflict = await input.readTerminal();
      return afterConflict
        ? { status: "settled", terminalEvent: afterConflict }
        : { status: "superseded" };
    });
    if (observation.status === "settled") return observation;
    if (observation.status === "superseded") reportUnresolved(input);
  } catch {
    // Downstream availability cannot invalidate the already-persisted command.
    reportUnresolved(input);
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
