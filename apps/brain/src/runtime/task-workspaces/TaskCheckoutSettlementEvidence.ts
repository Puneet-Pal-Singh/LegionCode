import { JsonRecordSchema, TurnDiffPayloadSchema, TurnWorkspaceSnapshotSchema } from "@repo/platform-protocol";
import { LifecycleEventSchema, type LifecycleEvent } from "@repo/platform-protocol/lifecycle";

/** Committed canonical evidence only; this proves neither physical closure nor
 * the release of a secure-session lease. Native payloads may remain inline. */
export function requireTaskCheckoutSettlementEvidence(
  events: readonly LifecycleEvent[],
  scope: Readonly<{ turnId: string; threadId: string; runAttemptId: string }>,
  artifactCapture: "required" | "omitted_read_only" = "required",
): Extract<LifecycleEvent, { type: "turn.completed" | "turn.failed" | "turn.interrupted" }> {
  events = events.map((event) => LifecycleEventSchema.parse(event));
  const terminals = events.filter((event) =>
    event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted");
  const terminal = terminals[0];
  if (!terminal || terminals.length !== 1 || events.at(-1) !== terminal ||
      events.some((event, index) => event.turnId !== scope.turnId ||
        event.threadId !== scope.threadId || event.runAttemptId !== scope.runAttemptId || event.sequence !== index + 1 ||
        event.producer.kind !== "runtime_kernel" || event.producer.id !== terminal.producer.id)) {
    throw new Error("Canonical checkout terminal evidence is incomplete or mismatched");
  }
  const snapshots = events.filter((event) => event.type === "workspace.snapshot_captured")
    .map((event) => {
      const capture = JsonRecordSchema.parse(JsonRecordSchema.parse(event.payload).snapshot);
      return { sequence: event.sequence, snapshot: TurnWorkspaceSnapshotSchema.parse(capture.snapshot) };
    });
  const starts = snapshots.filter(({ snapshot }) => snapshot.phase === "start");
  const ends = snapshots.filter(({ snapshot }) => snapshot.phase === "terminal");
  const diffs = events.filter((event) => event.type === "turn.diff_updated");
  // The actual Native Plan owner deliberately omits artifact capture. Its
  // frozen runtime manifest, never a caller's mode label, selects this policy.
  if (artifactCapture === "omitted_read_only") {
    if (snapshots.length !== 0 || diffs.length !== 0)
      throw new Error("Read-only canonical checkout unexpectedly captured mutation artifacts");
    return terminal;
  }
  if (starts.length !== 1 || ends.length !== 1 || diffs.length !== 1)
    throw new Error("Canonical checkout snapshot/diff evidence is incomplete");
  const start = starts[0]!;
  const end = ends[0]!;
  const diffEvent = diffs[0]!;
  const diff = TurnDiffPayloadSchema.parse(JsonRecordSchema.parse(diffEvent.payload).diff);
  if (diff.turnId !== scope.turnId ||
      [start.snapshot, end.snapshot].some((snapshot) => snapshot.turnId !== scope.turnId || snapshot.snapshotKey !== scope.turnId) ||
      start.sequence >= end.sequence || end.sequence >= diffEvent.sequence || diffEvent.sequence >= terminal.sequence ||
      JSON.stringify(diff.startSnapshot) !== JSON.stringify(start.snapshot) ||
      JSON.stringify(diff.terminalSnapshot) !== JSON.stringify(end.snapshot)) {
    throw new Error("Canonical checkout snapshot/diff identities do not match");
  }
  return terminal;
}
