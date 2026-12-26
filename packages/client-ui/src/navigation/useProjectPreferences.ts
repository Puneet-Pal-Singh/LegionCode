import type { ThreadSidebarItem, ThreadSidebarReadModel } from "@legioncode/sdk";
import { useMemo, useState } from "react";
import { useAppAccount } from "../account/AccountProvider.js";

interface Preference { pinned?: boolean; alias?: string }

function read(key: string | undefined) {
  const result = new Map<string, Preference>();
  if (!key) return result;
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data)) for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
      const value = entry[1];
      result.set(entry[0], { pinned: value?.pinned === true,
        alias: typeof value?.alias === "string" ? value.alias.trim().slice(0, 80) : undefined });
    }
  } catch { /* An unavailable device preference must not hide a project. */ }
  return result;
}

export function useProjectPreferences(source: ThreadSidebarReadModel) {
  const account = useAppAccount()?.user.id;
  const key = account ? "legioncode.sidebar.projects:" + account : undefined;
  const [state, setState] = useState(() => ({ key, values: read(key) }));
  if (state.key !== key) setState({ key, values: read(key) });
  // Apply names once for project rows, search, Activity and pinned chats.
  // Checkout identity and the canonical name stay untouched.
  const model = useMemo(() => {
    if (!state.values.size) return source;
    function labelChat(item: ThreadSidebarItem) {
      const alias = state.values.get(item.workspaceSelectionId)?.alias;
      return alias ? { ...item, workspaceLabel: alias } : item;
    }
    return {
      ...source,
      pinned: source.pinned.map(labelChat),
      archived: source.archived.map(labelChat),
      workspaceGroups: source.workspaceGroups.map(group => {
        const alias = state.values.get(group.workspaceSelectionId)?.alias;
        return alias ? { ...group, label: alias, threads: group.threads.map(labelChat) } : group;
      }),
    };
  }, [source, state.values]);
  function rename(id: string, name: string) {
    const original = source.workspaceGroups.find(group => group.workspaceSelectionId === id)?.label;
    const values = new Map(state.values);
    const next = { ...values.get(id), alias: name === original ? undefined : name };
    if (!next.alias && !next.pinned) values.delete(id);
    else values.set(id, next);
    setState({ key, values });
    if (key) {
      try { localStorage.setItem(key, JSON.stringify([...values])); }
      catch { console.warn("Project preferences will reset when the sidebar reloads."); }
    }
  }
  return { model, values: state.values, rename };
}
