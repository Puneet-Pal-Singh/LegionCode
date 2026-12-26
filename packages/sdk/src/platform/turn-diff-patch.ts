import { createDiffContentReader, type DiffContent } from "@repo/shared-types";
import type { TurnDiffPayload } from "@repo/platform-protocol";

// A single immutable snapshot feeds the transcript, workflow and review panes.
// Release the patch index when those readers drop the snapshot.
const readers = new WeakMap<TurnDiffPayload, {
  patch: string;
  read: ReturnType<typeof createDiffContentReader>;
}>();

export function buildDiffContentFromTurnDiff(
  turnDiff: TurnDiffPayload,
  path: string,
): DiffContent | null {
  let reader = readers.get(turnDiff);
  if (!reader || reader.patch !== turnDiff.patch) {
    reader = { patch: turnDiff.patch, read: createDiffContentReader(turnDiff.patch) };
    readers.set(turnDiff, reader);
  }
  return reader.read(path);
}
