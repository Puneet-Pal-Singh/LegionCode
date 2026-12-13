import type { TerminalOpen, TerminalModel } from "../../shared/desktop-terminal";
import type { HarnessKind } from "@repo/platform-protocol";
import { useCallback, useState } from "react";
import { BROWSER_TAB_LIMIT } from "../../shared/desktop-browser";

export type LocalAgentTab = { kind: HarnessKind; setup?: TerminalOpen["setup"]; model?: TerminalModel; draft?: string; append?: (proposal: string) => boolean };

export type DesktopSidebarTabKind = "new" | "files" | "changes" | "terminal";
export type DesktopSidebarTab = { id: string; title: string } & (
  | { kind: Exclude<DesktopSidebarTabKind, "terminal"> }
  | { kind: "terminal"; agent?: LocalAgentTab }
  | { kind: "browser"; initialUrl?: string }
);

const newTab = (): DesktopSidebarTab => ({ id: crypto.randomUUID(), kind: "new", title: "New tab" });
const changesTab: DesktopSidebarTab = { id: "changes", kind: "changes", title: "Changes" };

export function useDesktopSidebarTabs(showChanges = false) {
  const [state, setState] = useState<{ tabs: DesktopSidebarTab[]; activeId: string; floatingId: string | null }>(() => {
    const tab = showChanges ? changesTab : newTab();
    return { tabs: [tab], activeId: tab.id, floatingId: null };
  });

  const selectTab = (id: string) => setState((current) => ({
    ...current,
    activeId: id,
    floatingId: current.tabs.some((tab) => tab.id === id && tab.kind === "browser") ? null : current.floatingId,
  }));
  const floatBrowser = (id: string) => setState((current) =>
    current.activeId === id && current.tabs.some((tab) => tab.id === id && tab.kind === "browser")
      ? { ...current, floatingId: id } : current);
  const hideFloatingBrowser = () => setState((current) => ({ ...current, floatingId: null }));
  const addTab = () => {
    const tab = newTab();
    setState((current) => ({ ...current, tabs: [...current.tabs, tab], activeId: tab.id }));
  };
  const closeTab = (id: string) => {
    const replacement = newTab();
    setState((current) => {
      const index = current.tabs.findIndex((tab) => tab.id === id);
      const tabs = current.tabs.filter((tab) => tab.id !== id);
      if (!tabs.length) return { tabs: [replacement], activeId: replacement.id, floatingId: null };
      return {
        floatingId: current.floatingId === id ? null : current.floatingId,
        tabs,
        activeId: current.activeId === id
          ? tabs[Math.min(index, tabs.length - 1)]!.id
          : current.activeId,
      };
    });
  };
  const openTool = useCallback((tool: DesktopSidebarTab) => {
    setState((current) => {
      const floatingId = tool.kind === "browser" ? null : current.floatingId;
      if (current.tabs.some((tab) => tab.id === tool.id)) {
        return {
          floatingId,
          tabs: current.tabs.filter((tab) => tab.id !== current.activeId || tab.kind !== "new"),
          activeId: tool.id,
        };
      }
      const fromLauncher = current.tabs.some((tab) => tab.id === current.activeId && tab.kind === "new");
      return {
        floatingId,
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

  return { ...state, selectTab, addTab, closeTab, openTool, openChanges, openBrowser, renameTab, floatBrowser, hideFloatingBrowser };
}
