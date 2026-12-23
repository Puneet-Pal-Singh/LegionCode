import { createContext, useContext, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useAppAccount } from "../account/AccountProvider.js";
import type { SectionActions } from "./SectionMenu.js";

type Lookup = (id: string) => SectionActions | undefined;

// A personal reminder is independent of the server's terminal-turn receipt.
const changed = "legioncode:unread-reminders";
function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

function reminders(key: string) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function parse(raw: string | null): Set<string> {
  if (raw) {
    try {
      const ids: unknown = JSON.parse(raw);
      if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === "string"));
    } catch { /* Ignore invalid device preferences. */ }
  }
  return new Set();
}

const Navigation = createContext<{
  sections: RefObject<Lookup | null>;
  replies: Map<string, string>;
  unread: ReadonlySet<string>;
  setUnread(id: string, value: boolean): void;
} | null>(null);

export function ThreadNavigationProvider({ children }: { children: ReactNode }) {
  const owner = useAppAccount()?.user.id;
  const sections = useRef<Lookup | null>(null);
  // Keep previews only for chats viewed in this window and account. Never
  // open a checkout, request transcript access or persist text on hover.
  const key = "legioncode.unread-reminders:" + (owner ?? "local");
  const raw = useSyncExternalStore(subscribe, () => reminders(key), () => null);
  const replies = useMemo(() => new Map<string, string>(), [owner]);
  const value = useMemo(() => ({
    sections, replies, unread: parse(raw),
    setUnread(id: string, enabled: boolean) {
      const next = parse(reminders(key));
      if (enabled) next.add(id);
      else if (!next.delete(id)) return;
      localStorage.setItem(key, JSON.stringify([...next]));
      window.dispatchEvent(new Event(changed));
    },
  }), [key, raw, replies]);
  return <Navigation.Provider value={value}>{children}</Navigation.Provider>;
}

export function useThreadNavigation() {
  return useContext(Navigation);
}
