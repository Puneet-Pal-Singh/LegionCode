import { useState } from "react";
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

export function useProjectPreferences() {
  const account = useAppAccount()?.user.id;
  const key = account ? "legioncode.sidebar.projects:" + account : undefined;
  const [state, setState] = useState(() => ({ key, values: read(key) }));
  if (state.key !== key) setState({ key, values: read(key) });
  function update(id: string, change: Preference) {
    const values = new Map(state.values);
    const next = { ...values.get(id), ...change };
    if (!next.alias && !next.pinned) values.delete(id);
    else values.set(id, next);
    setState({ key, values });
    if (key) {
      try { localStorage.setItem(key, JSON.stringify([...values])); }
      catch { console.warn("Project preferences will reset when the sidebar reloads."); }
    }
  }
  return { values: state.values, update };
}
