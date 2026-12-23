import { createContext, useContext, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useAppAccount } from "../account/AccountProvider.js";
import type { SectionActions } from "./SectionMenu.js";

type Lookup = (id: string) => SectionActions | undefined;

const Navigation = createContext<{
  sections: RefObject<Lookup | null>;
  replies: Map<string, string>;
} | null>(null);

export function ThreadNavigationProvider({ children }: { children: ReactNode }) {
  const owner = useAppAccount()?.user.id;
  const sections = useRef<Lookup | null>(null);
  // Keep previews only for chats viewed in this window and account. Never
  // open a checkout, request transcript access or persist text on hover.
  const value = useMemo(() => ({ sections, replies: new Map<string, string>() }), [owner]);
  return <Navigation.Provider value={value}>{children}</Navigation.Provider>;
}

export function useThreadNavigation() {
  return useContext(Navigation);
}
