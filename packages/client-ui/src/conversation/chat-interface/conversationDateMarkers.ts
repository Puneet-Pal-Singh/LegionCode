import type { ChatInterfaceEntry } from "./chatEntries.js";

export function conversationDateMarkers(
  entries: readonly ChatInterfaceEntry[],
): ReadonlySet<string> {
  const markers = new Set<string>();
  let previousActivity = -Infinity;
  let nextMidnight = -Infinity;
  const calendar = new Date(0);
  for (const entry of entries) {
    const at =
      entry.kind === "message"
        ? entry.message.createdAt
        : entry.projection.startedAt;
    const time = typeof at === "string" ? Date.parse(at) : at?.getTime() ?? NaN;
    const isBoundary =
      entry.kind === "message"
        ? entry.message.role === "user"
        : Boolean(entry.projection.continuationOfTurnId);
    if (isBoundary && time > previousActivity && time >= nextMidnight && Number.isFinite(previousActivity)) {
      // Activity only moves forward. Reuse the local day boundary for all
      // later messages that day, including days with a clock change.
      if (previousActivity >= nextMidnight) {
        calendar.setTime(previousActivity);
        nextMidnight = calendar.setHours(24, 0, 0, 0);
      }
      if (time >= nextMidnight) {
        markers.add(entry.kind === "message" ? entry.message.id : entry.key);
      }
    }
    const settled =
      entry.kind === "workflow" && entry.projection.settledAt
        ? Date.parse(entry.projection.settledAt)
        : NaN;
    if (time > previousActivity) previousActivity = time;
    if (settled > previousActivity) previousActivity = settled;
  }
  return markers;
}
