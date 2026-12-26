import type { WorkspaceToolTab } from "./WorkspaceToolsPanel.js";

export const createLauncherTab = () => ({
  id: crypto.randomUUID(), kind: "new", title: "New tab",
} as const);

export const changesTab = { id: "changes", kind: "changes", title: "Changes" } as const;

type TabState<T extends WorkspaceToolTab> = { tabs: T[]; activeId: string };

/** Launch into the current blank tab, or focus an existing tool without duplicating it. */
export function openWorkspaceTool<T extends WorkspaceToolTab>(
  { tabs, activeId }: TabState<T>, tool: T,
): TabState<T> {
  const fromLauncher = (tab: T) => tab.id === activeId && tab.kind === "new";
  if (tabs.some((tab) => tab.id === tool.id)) {
    return {
      tabs: tabs.filter((tab) => !fromLauncher(tab)).map((tab) => tab.id === tool.id ? tool : tab),
      activeId: tool.id,
    };
  }
  return {
    tabs: tabs.some(fromLauncher)
      ? tabs.map((tab) => fromLauncher(tab) ? tool : tab)
      : [...tabs, tool],
    activeId: tool.id,
  };
}

export function closeWorkspaceTool<T extends WorkspaceToolTab>(
  { tabs, activeId }: TabState<T>, id: string, replacement: T,
): TabState<T> {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return { tabs, activeId };
  const remaining = tabs.filter((tab) => tab.id !== id);
  if (!remaining.length) return { tabs: [replacement], activeId: replacement.id };
  return {
    tabs: remaining,
    activeId: activeId === id ? remaining[Math.min(index, remaining.length - 1)]!.id : activeId,
  };
}
