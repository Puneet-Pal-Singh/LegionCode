import type { ThreadSidebarReadModel } from "@legioncode/sdk";
import type { DevicePreferences } from "../settings/devicePreferences.js";

/** Order only project lists. Pins, archives and activity keep their own semantics. */
export function orderSidebarProjects(
  model: ThreadSidebarReadModel,
  projectOrder: DevicePreferences["projectOrder"],
  chatOrder: DevicePreferences["chatOrder"],
) {
  const groups = model.workspaceGroups.map((group) => {
    const threads = [...group.threads];
    if (chatOrder === "name") threads.sort((a, b) => a.title.localeCompare(b.title));
    if (chatOrder === "oldest") threads.reverse();
    return { ...group, threads };
  });
  if (projectOrder === "recent") {
    const latest = new Map<string, string>();
    for (const group of model.workspaceGroups) {
      latest.set(group.workspaceSelectionId, group.threads[0]?.updatedAt ?? "");
    }
    for (const item of model.pinned) {
      if (item.updatedAt > (latest.get(item.workspaceSelectionId) ?? "")) {
        latest.set(item.workspaceSelectionId, item.updatedAt);
      }
    }
    groups.sort((a, b) =>
      (latest.get(b.workspaceSelectionId) ?? "").localeCompare(latest.get(a.workspaceSelectionId) ?? ""),
    );
  }
  return groups;
}
