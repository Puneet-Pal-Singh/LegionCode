import { createContext } from "react";
import { buildDiffContentFromTurnDiff, type TurnDiffPayload, type TurnWorkflowProjection, type WorkflowItem } from "@legioncode/sdk";

type FileEdit = {
  operations: WorkflowItem[];
  snapshot: TurnDiffPayload | null;
  file?: TurnDiffPayload["files"][number];
};

export const WorkflowEdits = createContext<ReadonlyMap<string, FileEdit> | null>(null);

// Only consolidate settled work. Keep the first row at its original position
// across commentary and steering boundaries. Failures and requests stay put.
export function settledEdits(projection: TurnWorkflowProjection) {
  if (!projection.terminal) return null;
  const snapshot = projection.workspaceSnapshotState === "captured" &&
    projection.turnDiff?.turnId === projection.turnId ? projection.turnDiff : null;
  const files = new Map(snapshot?.files.map(file => [file.path, file]));
  const byPath = new Map<string, FileEdit>();
  const byId = new Map<string, FileEdit>();
  for (const item of projection.items) {
    if (item.toolFamily !== "edit" || item.status !== "completed" || !item.filePath) continue;
    const edit = byPath.get(item.filePath) ?? { operations: [], snapshot, file: files.get(item.filePath) };
    edit.operations.push(item);
    byPath.set(item.filePath, edit);
    byId.set(item.itemId, edit);
  }
  return byId;
}

export function editCounts(edit: FileEdit | undefined, operations: readonly WorkflowItem[]) {
  return edit?.file ?? ((edit?.operations ?? operations).length === 1 ? operations[0] : undefined);
}

// Parse patches only on expansion. Summing per-call counters double-counts
// overwritten lines. Without a snapshot, keep excerpts explicitly partial.
export function editPreview(edit: FileEdit | undefined, operations: readonly WorkflowItem[]) {
  if (edit?.snapshot && edit.file) {
    const diff = buildDiffContentFromTurnDiff(edit.snapshot, edit.file.path);
    if (diff?.isBinary) return { text: null, message: "Binary file changed." };
    if (diff?.hunks.length) {
      const text = diff.hunks.flatMap(hunk => [hunk.header, ...hunk.lines.map(line => line.content)]).join("\n");
      return { text, excerpt: false };
    }
  }
  const parts = (edit?.operations ?? operations).map(item => item.diffPreview || item.editExcerpt?.text);
  const text = parts.filter(Boolean).join("\n…\n");
  return { text, excerpt: true, partial: parts.some(part => !part), message: "No saved change preview for this file." };
}
