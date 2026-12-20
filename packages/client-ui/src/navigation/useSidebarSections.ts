import type { SidebarPreferences, SidebarResult, ThreadSidebarItem, ThreadSidebarPlacement } from "@legioncode/sdk";
import { useEffect, useRef, useState } from "react";
import { useAppAccount } from "../account/AccountProvider.js";

const refreshError = "Couldn’t refresh sidebar sections.";
const empty: SidebarPreferences = { sections: [], placements: [] };
const initial = { preferences: empty, revision: 0, conflict: false };

function deviceLayout(key: string): SidebarPreferences {
  try {
    const { sections, placements } = JSON.parse(localStorage.getItem(key) ?? "null") ?? {};
    if (Array.isArray(sections) && sections.every(name => typeof name === "string") &&
      Array.isArray(placements) && placements.every(item => typeof item?.key === "string" &&
        (item.section === null || sections.includes(item.section)) && typeof (item.pinned ?? false) === "boolean"))
      return { sections, placements };
  } catch { /* An invalid device cache must never hide chats. */ }
  return empty;
}

export type CreateSectionChat = (place: (selectionId: string, placement: ThreadSidebarPlacement) => void) => void | Promise<void>;

export const chatKey = (item: Pick<ThreadSidebarItem, "selectionId" | "placement">) =>
  (item.placement === "hosted" ? "chat:" : "device-chat:") + item.selectionId;

export function useSidebarSections(visible: boolean) {
  const account = useAppAccount();
  const owner = account?.user.id;
  const sync = !!owner && !!account?.user.cloudAccess;
  const online = sync && !account?.offline;
  const key = "legioncode.sidebar.sections:" + owner;
  const client = useRef(account);
  client.current = account;
  const [state, setState] = useState(() => ({ key, local: deviceLayout(key), remote: initial }));
  const [error, setError] = useState("");
  const saving = useRef(false);
  if (state.key !== key) {
    setState({ key, local: deviceLayout(key), remote: initial });
    setError("");
  }
  function accept(remote: SidebarResult) {
    setState(old => old.key !== key || old.remote.revision >= remote.revision ? old : { ...old, remote });
  }
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let pending = false;
    async function refresh() {
      if (document.hidden || pending || saving.current) return;
      setState(old => old.key === key ? { ...old, local: deviceLayout(key) } : old);
      if (!owner || !online || !client.current) return;
      pending = true;
      try {
        const result = await client.current.cloudClient().sidebarPreferences({ owner });
        if (active) {
          accept(result);
          setError(current => current === refreshError ? "" : current);
        }
      } catch {
        if (active) setError(current => current || refreshError);
      } finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [key, owner, online, visible]);

  const { local, remote } = state;
  const sections = [...new Set([...remote.preferences.sections, ...local.sections])];
  const items = new Map([...local.placements, ...remote.preferences.placements].map(item => [item.key, item]));
  const get = (id: string) => items.get(id);

  async function save(id: string, section: string | null, pinned?: boolean) {
    if (saving.current) { setError("A sidebar change is still saving. Try again."); return false; }
    saving.current = true;
    setError("");
    const device = id.startsWith("device-") || !sync;
    const replace = (layout: SidebarPreferences, includeItem: boolean): SidebarPreferences => {
      const names = section && !layout.sections.includes(section) ? [...layout.sections, section] : layout.sections;
      if (!includeItem) return { ...layout, sections: names };
      const placements = layout.placements.filter(item => item.key !== id);
      if (section || pinned !== undefined) placements.push({ key: id, section, pinned });
      return { sections: names, placements };
    };
    try {
      if (sync && (!device || (section && !remote.preferences.sections.includes(section)))) {
        if (!online || !client.current || !owner) throw new Error();
        const api = client.current.cloudClient();
        let base = remote;
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await api.sidebarPreferences({ owner,
            update: { revision: base.revision, preferences: replace(base.preferences, !device) } });
          accept(result);
          if (!result.conflict) break;
          if (attempt || JSON.stringify(result.preferences.placements.find(item => item.key === id)) !==
            JSON.stringify(base.preferences.placements.find(item => item.key === id))) throw new Error();
          base = result;
        }
      }
      if (device) {
        const layout = replace(deviceLayout(key), true);
        localStorage.setItem(key, JSON.stringify(layout));
        setState(old => old.key === key ? { ...old, local: layout } : old);
      }
      return true;
    } catch {
      if (client.current?.user.id === owner) setError("Couldn’t save this sidebar change. Check your connection and try again.");
      return false;
    }
    finally { saving.current = false; }
  }

  const [creating, setCreating] = useState<{ key: string; move: (name: string) => void }>();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  function menu(id: string, project: boolean, afterMove?: () => void) {
    const move = async (name: string | null) => {
      if (!await save(id, name, project ? false : undefined) || client.current?.user.id !== owner) return;
      if (name) setCollapsed(current => { const next = new Set(current); next.delete(name); return next; });
      afterMove?.();
    };
    return { sections, selected: get(id)?.section, move, create: () => setCreating({ key, move }) };
  }
  const [starting, setStarting] = useState(false);
  async function startChat(name: string, create: CreateSectionChat) {
    if (starting) return;
    if (saving.current) { setError("A sidebar change is still saving. Try again."); return; }
    setStarting(true);
    setError("");
    try {
      // Desktop Cloud allocates an ID on first send. Never guess from the next selected chat.
      await create((selectionId, placement) => {
        if (owner === client.current?.user.id) void menu(chatKey({ selectionId, placement }), false).move(name);
      });
    } catch {
      if (owner === client.current?.user.id) setError("Couldn’t create a chat in this section. Try again.");
    } finally { setStarting(false); }
  }
  return { sections, get, menu, collapsed, setCollapsed, startChat, starting, error, dismiss: () => setError(""),
    pin: (id: string, pinned: boolean) => void save(id, null, pinned),
    dialog: visible && creating?.key === key ? { sections, close: () => setCreating(undefined), move: creating.move } : null };
}
