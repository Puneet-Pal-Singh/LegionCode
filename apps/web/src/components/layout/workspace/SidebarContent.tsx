import { lazy, Suspense, useState } from "react";
import { createPortal } from "react-dom";
import { launcherPageAddress, useEnvironmentTab, clampRightSidebarWidth, WorkspaceToolsPanel } from "@legioncode/client-ui";
import type { SavedChatSourcesProjection } from "../../../lib/saved-chat-sources";
import type { useWorkspaceState } from "./useWorkspaceState";
import { WorkspaceFilesTree, type WorkspaceFilesTreeProps } from "./WorkspaceFilesTree";
import { WorkspaceSurfaceBody } from "./WorkspaceSurfaceBody";

const SidebarFiles = lazy(async () => ({ default: (await import("./SidebarFiles")).SidebarFiles }));
const SidebarChanges = lazy(async () => ({ default: (await import("./SidebarChanges")).SidebarChanges }));

export interface WebPanelHost {
  target: HTMLDivElement | null;
  visible: boolean;
  onResize: (width: number) => void;
  onClose: () => void;
}

interface SidebarContentProps {
  host: WebPanelHost;
  state: ReturnType<typeof useWorkspaceState>;
  files: WorkspaceFilesTreeProps;
  savedSources?: SavedChatSourcesProjection;
}

const webBrowser = {
  isAddress: (input: string) => /^https?:\/\//iu.test(input),
  open(input: string) {
    const url = launcherPageAddress(input);
    if (!url) return false;
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  },
};

/** Keep session and Git providers in scope while using the same frame slot as Desktop. */
export function SidebarContent({ host, state, files, savedSources }: SidebarContentProps) {
  const [changesOpen, setChangesOpen] = useState(true);
  const [filesOpen, setFilesOpen] = useState(true);
  const environment = useEnvironmentTab(state.openTool);
  if (!host.target) return null;
  const openFiles = (query = "") => {
    setFilesOpen(true);
    state.openFilesTab(query);
  };

  return createPortal(
    <WorkspaceToolsPanel
      className="web-sidebar-panel"
      tabs={state.tabs}
      activeId={state.activeId}
      onAddTab={state.addTab}
      onCloseTab={id => environment.close(id, state.closeTab)}
      onSelectTab={state.selectTab}
      onClose={host.onClose}
      visible={host.visible}
      onResize={(width) => host.onResize(clampRightSidebarWidth(width))}
      browser={webBrowser}
      actions={{ files: openFiles, changes: state.openChanges }}
      onSearchFiles={files.repo || files.checkoutTurn ? openFiles : undefined}
    >
      {(tab, active) => {
        if (tab.kind === "environment") return environment.content;
        if (!active || !host.visible) return null;
        if (tab.kind === "changes") {
          return <Suspense fallback={<p role="status" className="p-3 text-sm">Loading changes…</p>}>
            <SidebarChanges open={changesOpen} toggle={() => setChangesOpen(open => !open)} />
          </Suspense>;
        }
        if (!("content" in tab)) return null;
        const { content } = tab;
        if (content.kind === "empty" && !files.repo && !files.checkoutTurn) {
          return (
            <p role="status" className="flex h-full items-center justify-center p-4 text-zinc-400">
              Choose a project or start a task to browse files.
            </p>
          );
        }
        if (content.kind === "empty" || content.kind === "file") {
          return <Suspense fallback={<p role="status" className="p-3 text-sm">Loading files…</p>}>
            <SidebarFiles files={files} selected={content.kind === "file" ? content : null}
              query={state.fileQuery} onQueryChange={state.setFileQuery}
              loading={state.isLoadingContent} error={state.contentError}
              open={filesOpen} toggle={() => setFilesOpen(open => !open)} />
          </Suspense>;
        }
        return (
          <WorkspaceSurfaceBody
            reviewActive={false}
            reviewContent={null}
            selectedFile={null}
            selectedDiff={content.kind === "diff" ? content : null}
            selectedContext={content.kind === "context" ? content : null}
            selectedSources={content.kind === "sources"}
            savedSources={savedSources}
            isLoadingContent={state.isLoadingContent}
            contentError={state.contentError}
            filesOpen={filesOpen}
            onToggleFiles={() => setFilesOpen((open) => !open)}
            railPlacement="inline"
            filesRail={<WorkspaceFilesTree {...files}
              filter={{ query: state.fileQuery, onChange: state.setFileQuery }} />}
          />
        );
      }}
    </WorkspaceToolsPanel>,
    host.target,
  );
}
