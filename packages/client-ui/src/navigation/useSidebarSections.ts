import type { SidebarPreferences, SidebarResult, ThreadSidebarItem, ThreadSidebarPlacement } from "@legioncode/sdk";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useAppAccount } from "../account/AccountProvider.js";
import { chatKey, orderSidebarChats, positionChats, sidebarSectionOrder } from "./sidebarPlacement.js";

export { chatKey };
type Change = (layout: SidebarPreferences) => SidebarPreferences;
type PinChange = () => void | Promise<void>;

const refreshError = "Couldn’t refresh sidebar sections.";
const empty: SidebarPreferences = { sections: [], placements: [] };
const initial = { preferences: empty, revision: 0, conflict: false };

function deviceLayout(key: string): SidebarPreferences {
  try {
    const { sections, placements, sectionOrder } = JSON.parse(localStorage.getItem(key) ?? "null") ?? {};
    if (Array.isArray(sections) && sections.every(name => typeof name === "string") &&
      Array.isArray(placements) && placements.every(item => typeof item?.key === "string" &&
        (item.section === null || sections.includes(item.section)) && typeof (item.pinned ?? false) === "boolean" &&
        (item.position === undefined || (Number.isSafeInteger(item.position) && item.position >= 0))))
      return { sections, placements, sectionOrder: Array.isArray(sectionOrder) ? sectionOrder : undefined };
  } catch { /* An invalid device cache must never hide chats. */ }
  return empty;
}

export type CreateSectionChat = (place: (selectionId: string, placement: ThreadSidebarPlacement) => void) => void | Promise<void>;

export function useSidebarSections(visible: boolean, { collapsed, setCollapsed }: {
  collapsed: Set<string>;
  setCollapsed: Dispatch<SetStateAction<Set<string>>>;
}) {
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

  const [pendingOrder, setPendingOrder] = useState<{ key: string; cloud: SidebarPreferences; device: SidebarPreferences }>();
  const { local, remote } = state;
  const view = pendingOrder?.key === key ? pendingOrder : { cloud: remote.preferences, device: local };
  const names = [...new Set([...view.cloud.sections, ...view.device.sections])];
  const sectionOrder = sidebarSectionOrder(names, view.cloud.sectionOrder ?? view.device.sectionOrder);
  const sections = sectionOrder.filter(id => id.startsWith("section:")).map(id => id.slice(8));
  const items = new Map([...view.device.placements, ...view.cloud.placements].map(item => [item.key, item]));
  const get = (id: string) => items.get(id);

  async function persist(cloud?: Change, device?: Change, retryKey?: string, onPinChange?: PinChange) {
    if (saving.current) { setError("A sidebar change is still saving. Try again."); return false; }
    if (client.current?.user.id !== owner) return false;
    saving.current = true;
    setError("");
    let rollback: (() => Promise<void>) | undefined;
    try {
      if (cloud) {
        if (!online || !client.current || !owner) throw new Error();
        // Show the drop immediately. Clearing this view restores the last
        // confirmed layout on failure or the latest server order on conflict.
        if (!retryKey) setPendingOrder({ key, cloud: cloud(remote.preferences), device: device?.(local) ?? local });
        const api = client.current.cloudClient();
        let base = remote;
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await api.sidebarPreferences({ owner,
            update: { revision: base.revision, preferences: cloud(base.preferences) } });
          if (client.current?.user.id !== owner) return false;
          accept(result);
          if (!result.conflict) {
            // Pinning is owned by the native session service. If that request
            // fails, undo only our revision, preserving concurrent edits.
            if (onPinChange) rollback = async () => {
              const restored = await api.sidebarPreferences({ owner,
                update: { revision: result.revision, preferences: base.preferences } });
              accept(restored);
              if (restored.conflict) throw new Error();
            };
            break;
          }
          // A reorder depends on multiple placements. Never overwrite a newer layout.
          if (!retryKey || attempt || JSON.stringify(result.preferences.placements.find(item => item.key === retryKey)) !==
            JSON.stringify(base.preferences.placements.find(item => item.key === retryKey))) throw new Error();
          base = result;
        }
      }
      if (onPinChange) {
        try { await onPinChange(); }
        catch {
          if (client.current?.user.id !== owner) return false;
          await rollback?.();
          setError("Couldn’t change this chat’s pin. Try again.");
          return false;
        }
        if (client.current?.user.id !== owner) return false;
      }
      if (device) {
        const layout = device(deviceLayout(key));
        localStorage.setItem(key, JSON.stringify(layout));
        setState(old => old.key === key ? { ...old, local: layout } : old);
      }
      return true;
    } catch {
      if (client.current?.user.id === owner) setError("Couldn’t save this sidebar change. Check your connection and try again.");
      return false;
    }
    finally { saving.current = false; setPendingOrder(undefined); }
  }

  function save(id: string, section: string | null, pinned?: boolean) {
    const device = id.startsWith("device-") || !sync;
    const addSection: Change = layout => section && !layout.sections.includes(section)
      ? { ...layout, sections: [...layout.sections, section] } : layout;
    const replace: Change = layout => {
      const placements = layout.placements.filter(item => item.key !== id);
      if (section || pinned !== undefined) placements.push({ key: id, section, pinned });
      return { ...addSection(layout), placements };
    };
    if (!device) return persist(replace, undefined, id);
    const create = sync && section && !remote.preferences.sections.includes(section);
    return persist(create ? addSection : undefined, replace, id);
  }

  function moveSection(id: string, target: string, edge: "before" | "after") {
    const order = sectionOrder.filter(value => value !== id);
    if (!sectionOrder.includes(id) || !order.includes(target)) return Promise.resolve(false);
    order.splice(order.indexOf(target) + (edge === "after" ? 1 : 0), 0, id);
    const update: Change = layout => ({ ...layout, sectionOrder: order.filter(value =>
      !value.startsWith("section:") || layout.sections.includes(value.slice(8))) });
    return sync ? persist(update) : persist(undefined, update);
  }

  async function moveChat(item: ThreadSidebarItem, section: string | null,
    orderedItems: readonly ThreadSidebarItem[], pinned = false, onPinChange?: PinChange) {
    const id = chatKey(item);
    if ((section && !sections.includes(section)) || !orderedItems.some(row => chatKey(row) === id)) return false;
    const hosted = item.placement === "hosted";
    const cloud = sync && (hosted || (section && !remote.preferences.sections.includes(section)));
    const device = !sync || orderedItems.some(row => row.placement !== "hosted");
    const saved = await persist(
      cloud ? layout => positionChats(layout, hosted ? orderedItems : [], id, section, pinned, "cloud") : undefined,
      device ? layout => positionChats(layout, orderedItems, id, section, pinned, sync ? "device" : "both") : undefined,
      undefined, onPinChange,
    );
    if (saved && section) setCollapsed(current => { const next = new Set(current); next.delete(section); return next; });
    return saved;
  }

  const [creating, setCreating] = useState<{ key: string; move: (name: string) => void }>();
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
  const orderChats = (rows: readonly ThreadSidebarItem[]) => orderSidebarChats(rows, items);
  return { sections, sectionOrder, moveSection, orderChats, moveChat, get, menu, collapsed, setCollapsed,
    startChat, starting, error, dismiss: () => setError(""),
    pin: (id: string, pinned: boolean) => void save(id, null, pinned),
    dialog: visible && creating?.key === key ? { sections, close: () => setCreating(undefined), move: creating.move } : null };
}
