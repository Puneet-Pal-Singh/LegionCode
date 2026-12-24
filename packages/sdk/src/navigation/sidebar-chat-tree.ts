import type { HostedSession } from "@repo/platform-protocol";
import type { ThreadSidebarItem } from "./thread-sidebar-projection.js";

/** A saved launch identifies a parent. Reading or messaging a chat never does.
 * Local threads are eligible only with a unique, host-approved Cloud mapping. */
export function sidebarChatParents(
  sessions: readonly HostedSession[],
  localWorkspaces?: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const hosted = new Map(sessions.map(session => [session.id, session]));
  const parents = new Map<string, string>();
  for (const { id, dispatch, workspaceId, userId, archivedAt } of sessions) {
    if (!dispatch || dispatch.owner !== userId || !workspaceId || archivedAt) continue;
    const source = dispatch.source;
    if (source.kind === "hosted") {
      const parent = hosted.get(source.id);
      if (!parent || parent.archivedAt || parent.dispatch ||
          parent.userId !== userId || parent.workspaceId !== workspaceId) continue;
    } else if (localWorkspaces?.get(source.id) !== workspaceId) continue;
    parents.set(id, source.id);
  }
  return parents;
}

export type SidebarChatBranch =
  | { kind: "parent"; count: number; expanded: boolean }
  | { kind: "activity-parent"; last: boolean }
  | { kind: "child"; parentTitle: string; last: boolean };

/** Project an already ordered, filtered list. Page whole families so an
 * off-page parent cannot strand a selected child. Leave missing parents flat. */
export function sidebarChatTree(
  items: readonly ThreadSidebarItem[],
  parents: ReadonlyMap<string, string> | undefined,
  collapsed: ReadonlySet<string>,
  limit: number,
  orderByActivity: boolean,
  activity?: { section: string; chats: ReadonlyMap<string, ThreadSidebarItem> },
) {
  const byId = new Map(items.map(item => [item.selectionId, item]));
  const children = new Map<string, ThreadSidebarItem[]>();
  const roots = new Set<ThreadSidebarItem>();
  let selectedRoot: ThreadSidebarItem | undefined;
  for (const item of items) {
    const id = parents?.get(item.selectionId);
    // A running child and its completed parent can be in different sections.
    // Borrow the parent's title only. Actions stay in each chat's own section.
    const parent = id && !parents?.has(id) ? (activity?.chats ?? byId).get(id) : undefined;
    if (parent && parent.workspaceSelectionId === item.workspaceSelectionId) {
      const siblings = children.get(parent.selectionId);
      if (siblings) siblings.push(item);
      else children.set(parent.selectionId, [item]);
      if (orderByActivity) roots.add(parent);
      if (item.isSelected) selectedRoot = parent;
    } else {
      roots.add(item);
      if (item.isSelected) selectedRoot = item;
    }
  }

  const page = Array.from(roots).slice(0, limit);
  if (selectedRoot && !page.includes(selectedRoot)) page.splice(-1, 1, selectedRoot);
  const branches = new Map<string, SidebarChatBranch>();
  const visibleThreads: ThreadSidebarItem[] = [];
  const headings = new Map<number, { key: string; title: string; count: number; expanded: boolean }[]>();
  for (const root of page) {
    const family = children.get(root.selectionId);
    if (!family) {
      visibleThreads.push(root);
      continue;
    }
    if (activity) {
      const key = activity.section + ":" + root.selectionId;
      const expanded = !collapsed.has(key);
      const members = byId.has(root.selectionId) ? [root, ...family] : family;
      // Several collapsed groups can precede the same next visible chat.
      const offset = visibleThreads.length;
      const before = headings.get(offset) ?? [];
      before.push({ key, title: root.title, count: members.length, expanded });
      headings.set(offset, before);
      const rows = expanded ? members : members.filter(item => item.isSelected);
      rows.forEach((item, index) => {
        visibleThreads.push(item);
        const last = index === rows.length - 1;
        branches.set(item.selectionId, item === root
          ? { kind: "activity-parent", last }
          : { kind: "child", parentTitle: root.title, last });
      });
      continue;
    }
    visibleThreads.push(root);
    const expanded = !collapsed.has(root.selectionId);
    branches.set(root.selectionId, { kind: "parent", count: family.length, expanded });
    if (!expanded) continue;
    family.forEach((child, index) => {
      visibleThreads.push(child);
      branches.set(child.selectionId, { kind: "child", parentTitle: root.title, last: index === family.length - 1 });
    });
  }
  return { branches, headings, visibleThreads, hasMore: roots.size > page.length };
}
