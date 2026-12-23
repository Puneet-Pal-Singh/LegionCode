import type { WorkflowItem } from "@legioncode/sdk";

type RowKind = "list" | "search" | "read" | "edit" | "approval" | "single";
type ActivityRow = { kind: RowKind; items: [WorkflowItem, ...WorkflowItem[]] };

function rowKind(item: WorkflowItem): RowKind {
  if (item.kind === "approval_request" && item.request?.state === "approved") return "approval";
  if (item.status !== "completed") return "single";
  if (item.toolName === "list_files") return "list";
  if (item.toolFamily === "search") return "search";
  if (item.filePath && (item.toolFamily === "read" || item.toolFamily === "edit")) return item.toolFamily;
  return "single";
}

// Compress only within a consecutive run of one kind. A write invalidates a
// read, and a failed or pending operation must remain visible in sequence.
export function activityRows(items: readonly WorkflowItem[]): ActivityRow[] {
  const rows: ActivityRow[] = [];
  const byTarget = new Map<string, ActivityRow>();
  let previous: RowKind | undefined;
  let receipts: ActivityRow | undefined;
  for (const item of items) {
    const kind = rowKind(item);
    if (kind === "approval") {
      if (receipts) receipts.items.push(item);
      else receipts = { kind, items: [item] };
      continue;
    }
    if (kind !== previous) byTarget.clear();
    previous = kind;
    const target = kind === "read" || kind === "edit" ? item.filePath! : kind;
    const existing = kind !== "single" && byTarget.get(target);
    if (existing) existing.items.push(item);
    else {
      const row: ActivityRow = { kind, items: [item] };
      rows.push(row);
      byTarget.set(target, row);
    }
  }
  if (receipts) rows.push(receipts);
  return rows;
}
