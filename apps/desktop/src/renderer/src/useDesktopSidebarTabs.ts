import { useCallback, useState } from "react";
import { BROWSER_TAB_LIMIT } from "../../shared/desktop-browser";

export type DesktopSidebarTabKind = "new" | "files" | "changes" | "terminal";
export type DesktopSidebarTab = { id: string; title: string } & (
  | { kind: DesktopSidebarTabKind }
  | { kind: "browser"; initialUrl?: string }
);

const newTab = (): DesktopSidebarTab => ({ id: crypto.randomUUID(), kind: "new", title: "New tab" });
const changesTab: DesktopSidebarTab = { id: "changes", kind: "changes", title: "Changes" };

export function useDesktopSidebarTabs(showChanges = false) {
  const [state, setState] = useState(() => {
    const tab = showChanges ? changesTab : newTab();
    return { tabs: [tab], activeId: tab.id };
  });

  const selectTab = (id: string) => setState((current) => ({ ...current, activeId: id }));
  const addTab = () => {
    const tab = newTab();
    setState((current) => ({ tabs: [...current.tabs, tab], activeId: tab.id }));
  };
  const closeTab = (id: string) => {
    const replacement = newTab();
    setState((current) => {
      const index = current.tabs.findIndex((tab) => tab.id === id);
      const tabs = current.tabs.filter((tab) => tab.id !== id);
      if (!tabs.length) return { tabs: [replacement], activeId: replacement.id };
      return {
        tabs,
        activeId: current.activeId === id
          ? tabs[Math.min(index, tabs.length - 1)]!.id
          : current.activeId,
      };
    });
  };
  const openTool = useCallback((tool: DesktopSidebarTab) => {
    setState((current) => {
      if (current.tabs.some((tab) => tab.id === tool.id)) {
        return {
          tabs: current.tabs.filter((tab) => tab.id !== current.activeId || tab.kind !== "new"),
          activeId: tool.id,
        };
      }
      const fromLauncher = current.tabs.some((tab) => tab.id === current.activeId && tab.kind === "new");
      return {
        tabs: fromLauncher
          ? current.tabs.map((tab) => tab.id === current.activeId ? tool : tab)
          : [...current.tabs, tool],
        activeId: tool.id,
      };
    });
  }, []);
  const renameTab = useCallback((id: string, title: string) => {
    setState((current) => {
      if (!current.tabs.some((tab) => tab.id === id && tab.title !== title)) return current;
      return { ...current, tabs: current.tabs.map((tab) => tab.id === id ? { ...tab, title } : tab) };
    });
  }, []);
  const browserAvailable = state.tabs.filter((tab) => tab.kind === "browser").length < BROWSER_TAB_LIMIT;
  const openBrowser = browserAvailable ? (initialUrl?: string) => {
    openTool({ id: crypto.randomUUID(), kind: "browser", title: "Browser", initialUrl });
  } : undefined;
  const openChanges = useCallback(() => openTool(changesTab), [openTool]);

  return { ...state, selectTab, addTab, closeTab, openTool, openChanges, openBrowser, renameTab };
}
