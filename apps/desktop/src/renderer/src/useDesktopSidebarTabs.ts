import { useDesktopSavedRead, type SavedRead } from "./DesktopSavedRead";
import { useSourcesTab, useSubagentTab, type SubagentTab, changesTab, createLauncherTab, openWorkspaceTool, closeWorkspaceTool } from "@legioncode/client-ui";
import type { TerminalOpen, TerminalModel } from "../../shared/desktop-terminal";
import type { HarnessKind } from "@repo/platform-protocol";
import { useCallback, useLayoutEffect, useState } from "react";
import { BROWSER_TAB_LIMIT } from "../../shared/desktop-browser";

export type LocalAgentTab = { kind: HarnessKind; setup?: TerminalOpen["setup"]; model?: TerminalModel; draft?: string; append?: (proposal: string) => boolean };

export type DesktopSidebarTabKind = "new" | "sources" | "files" | "changes" | "environment" | "terminal";
export type DesktopSidebarTab = { id: string; title: string } & (
  | { kind: Exclude<DesktopSidebarTabKind, "terminal"> }
  | { kind: "terminal"; agent?: LocalAgentTab }
  | SubagentTab
  | SavedRead
  | { kind: "browser"; initialUrl?: string }
);

export function useDesktopSidebarTabs(showPanel: () => void, showChanges = false) {
  const [state, setState] = useState<{ tabs: DesktopSidebarTab[]; activeId: string; floatingId: string | null }>(() => {
    const tab = showChanges ? changesTab : createLauncherTab();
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
    const tab = createLauncherTab();
    setState((current) => ({ ...current, tabs: [...current.tabs, tab], activeId: tab.id }));
  };
  const closeTab = (id: string) => {
    const replacement = createLauncherTab();
    setState((current) => ({
      ...closeWorkspaceTool(current, id, replacement),
      floatingId: current.floatingId === id ? null : current.floatingId,
    }));
  };
  const openTool = useCallback((tool: DesktopSidebarTab) => {
    setState((current) => ({
      ...openWorkspaceTool(current, tool),
      floatingId: tool.kind === "browser" ? null : current.floatingId,
    }));
  }, []);
  useSubagentTab(openTool, closeTab);
  useSourcesTab(() => {
    openTool({ id: "sources", kind: "sources", title: "Sources" });
    showPanel();
  });
  const reader = useDesktopSavedRead();
  useLayoutEffect(() => {
    if (!reader) return;
    reader.destination.current = openTool;
    return () => {
      reader.destination.current = null;
      const replacement = createLauncherTab();
      setState(current => current.tabs.some(tab => tab.kind === "file")
        ? { ...current, ...closeWorkspaceTool(current, "saved-read", replacement) }
        : current);
    };
  }, [reader, openTool]);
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
