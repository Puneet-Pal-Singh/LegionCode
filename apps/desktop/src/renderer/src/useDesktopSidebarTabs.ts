import { useCallback, useState } from "react";

export type DesktopSidebarTabKind = "new" | "files" | "changes" | "terminal";
export type DesktopSidebarTab = { id: string; kind: DesktopSidebarTabKind; title: string };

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
  const openChanges = useCallback(() => openTool(changesTab), [openTool]);

  return { ...state, selectTab, addTab, closeTab, openTool, openChanges };
}
