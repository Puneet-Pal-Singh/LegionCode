import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiffContent } from "@repo/shared-types";
import type {
  ContextBudgetSnapshot,
  UsageCostSnapshot,
} from "@legioncode/sdk";
import { useSubagentTab, type SubagentTab, environmentTab, changesTab, createLauncherTab, openWorkspaceTool, closeWorkspaceTool, type ContextSessionSnapshot, type WorkspaceToolTab } from "@legioncode/client-ui";

export interface SelectedFile {
  path: string;
  content: string;
  startingLineNumber?: number;
  branchFile?: { repository: string; branch: string };
  isBinary?: boolean;
  source?: "checkout" | "repository";
}

export interface SelectedDiff {
  path: string;
  content: DiffContent;
}

export type SidebarContentTab =
  | { id: "files"; kind: "empty"; path: "Open file" }
  | { id: "sources"; kind: "sources"; path: "Sources" }
  | {
      id: "context";
      kind: "context";
      path: "Context";
      budget: ContextBudgetSnapshot;
      usage: UsageCostSnapshot | null;
      session: ContextSessionSnapshot;
    }
  | ({ id: string; kind: "file" } & SelectedFile)
  | ({ id: string; kind: "diff" } & SelectedDiff);

type WebToolTab =
  | ReturnType<typeof createLauncherTab>
  | typeof environmentTab
  | typeof changesTab
  | SubagentTab
  | (WorkspaceToolTab & { content: SidebarContentTab });

export function useWorkspaceState() {
  const [state, setState] = useState<{ tabs: WebToolTab[]; activeId: string }>(() => {
    const tab = createLauncherTab();
    return { tabs: [tab], activeId: tab.id };
  });
  const [isLoadingContent, setIsLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState("");
  const contentTabs = useMemo(
    () => state.tabs.flatMap((tab) => "content" in tab ? [tab.content] : []),
    [state.tabs],
  );

  const initialTab = useRef(state.activeId);
  const active = state.tabs.find((tab) => tab.id === state.activeId);
  useEffect(() => {
    if (active?.id !== initialTab.current) {
      localStorage.setItem("legioncode_is_viewing_content", String(active?.kind === "file"));
    }
  }, [active]);

  const open = useCallback((tool: WebToolTab) => {
    setState((current) => openWorkspaceTool(current, tool));
    setContentError(null);
  }, []);
  useSubagentTab(open);
  const openContent = useCallback((content: SidebarContentTab) => {
    const kind = content.kind === "empty" ? "files" : content.kind;
    const title = kind === "files" ? "Files" : content.path.split("/").at(-1) || content.path;
    open({ id: content.id, kind, title, content });
  }, [open]);
  const openChanges = useCallback(() => open(changesTab), [open]);
  const openFileTab = useCallback((file: SelectedFile) => {
    openContent({ ...file, id: `file:${file.path}`, kind: "file" });
  }, [openContent]);
  const openFilesTab = useCallback((query = "") => {
    setFileQuery(query);
    openContent({ id: "files", kind: "empty", path: "Open file" });
  }, [openContent]);
  const openSourcesTab = useCallback(() => {
    openContent({ id: "sources", kind: "sources", path: "Sources" });
  }, [openContent]);
  const openContextTab = useCallback((
    budget: ContextBudgetSnapshot, usage: UsageCostSnapshot | null, session: ContextSessionSnapshot,
  ) => openContent({ id: "context", kind: "context", path: "Context", budget, usage, session }), [openContent]);

  const addTab = () => {
    const tab = createLauncherTab();
    setState(({ tabs }) => ({ tabs: [...tabs, tab], activeId: tab.id }));
  };
  const selectTab = (id: string) => {
    setState((current) => ({ ...current, activeId: id }));
    setContentError(null);
  };
  const closeTab = (id: string) => {
    const replacement = createLauncherTab();
    setState((current) => closeWorkspaceTool(current, id, replacement));
  };
  useSubagentTab(open, closeTab);

  return {
    ...state, openTool: open, contentTabs, addTab, closeTab, selectTab, openChanges, openFilesTab, openFileTab,
    openSourcesTab, openContextTab, fileQuery, setFileQuery, isLoadingContent, setIsLoadingContent,
    contentError, setContentError,
  };
}
