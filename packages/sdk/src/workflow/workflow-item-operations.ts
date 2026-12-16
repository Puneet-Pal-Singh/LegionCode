import type { ItemId } from "@repo/platform-protocol";
import type {
  TurnWorkflowProjection,
  WorkflowItem,
} from "./turn-workflow-projection.js";

export function upsertItem(
  projection: TurnWorkflowProjection,
  item: WorkflowItem,
): TurnWorkflowProjection {
  const index = projection.items.findIndex(
    (candidate) => candidate.itemId === item.itemId,
  );
  const items = projection.items.slice();
  if (index === -1) items.push(item);
  else items[index] = item;
  return { ...projection, items };
}

export function updateItem(
  projection: TurnWorkflowProjection,
  itemId: ItemId,
  update: (item: WorkflowItem) => WorkflowItem,
): TurnWorkflowProjection {
  // Streaming updates usually target the item that was just opened.
  const last = projection.items.length - 1;
  const index = projection.items[last]?.itemId === itemId
    ? last : projection.items.findIndex((item) => item.itemId === itemId);
  const current = projection.items[index];
  if (!current) return projection;
  const next = update(current);
  if (next === current) return projection;
  const items = projection.items.slice();
  items[index] = next;
  return { ...projection, items };
}
