import type { SidebarPreferences, ThreadSidebarItem } from "@legioncode/sdk";

type Placement = SidebarPreferences["placements"][number];

export const chatKey = (item: Pick<ThreadSidebarItem, "selectionId" | "placement">) =>
  (item.placement === "hosted" ? "chat:" : "device-chat:") + item.selectionId;

export function sidebarSectionOrder(names: string[], saved?: string[]) {
  const named = names.map(name => "section:" + name);
  const defaults = ["pinned", ...named, "projects", "recents", "archived"];
  if (!saved?.length) return defaults;
  const order = [...new Set(saved.filter(id => defaults.includes(id)))];
  for (const id of defaults) {
    if (order.includes(id)) continue;
    const projects = order.indexOf("projects");
    order.splice(named.includes(id) && projects >= 0 ? projects : order.length, 0, id);
  }
  return order;
}

// Unmoved chats keep following the user's chosen date/name sort. A manual
// position in Pinned does not apply when that chat returns to its project.
export function orderSidebarChats(
  rows: readonly ThreadSidebarItem[],
  placements: Map<string, Placement>,
) {
  function apply(items: readonly ThreadSidebarItem[], hosted: boolean) {
    const fixed: { item: ThreadSidebarItem; position: number }[] = [];
    const rest = items.filter(item => {
      if ((item.placement === "hosted") !== hosted) return true;
      const placement = placements.get(chatKey(item));
      if (placement?.position === undefined || Boolean(placement.pinned) !== item.isPinned) return true;
      fixed.push({ item, position: placement.position });
      return false;
    });
    fixed.sort((a, b) => a.position - b.position);
    for (const { item, position } of fixed) rest.splice(position, 0, item);
    return rest;
  }
  // Hosted positions count hosted rows only. Insert device rows afterwards
  // so local chat counts and identifiers never have to leave this device.
  const cloud = apply(rows.filter(item => item.placement === "hosted"), true);
  let index = 0;
  return apply(rows.map(item => item.placement === "hosted" ? cloud[index++]! : item), false);
}

export function positionChats(
  layout: SidebarPreferences,
  rows: readonly ThreadSidebarItem[],
  moved: string,
  section: string | null,
  pinned: boolean,
  scope: "device" | "cloud" | "both",
): SidebarPreferences {
  const entries = new Map(layout.placements.map(item => [item.key, item]));
  const mixed = rows.some(item => item.placement === "hosted");
  let hostedPosition = 0;
  rows.forEach((item, index) => {
    const hosted = item.placement === "hosted";
    if (scope !== "both" && hosted !== (scope === "cloud")) return;
    const key = chatKey(item);
    const position = hosted ? hostedPosition++ : index;
    const old = entries.get(key);
    // Pinned rows are rendered separately. Keep their home section so the
    // existing unpin action can return them there.
    if (key === moved) entries.set(key, { key, section: pinned ? old?.section ?? null : section, position, pinned });
    else if (old?.position !== undefined || (!hosted && mixed)) {
      entries.set(key, { key, section: old?.section ?? null, position, pinned });
    }
  });
  const sections = section && !layout.sections.includes(section) ? [...layout.sections, section] : layout.sections;
  return { ...layout, sections, placements: [...entries.values()] };
}
