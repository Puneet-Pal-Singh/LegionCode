import { useState } from "react";
import { createPortal } from "react-dom";
import { useEnvironmentTab, clampRightSidebarWidth, WorkspaceToolsPanel } from "@legioncode/client-ui";
import { ChangesPanel } from "../../sidebar/ChangesPanel";
import type { SavedChatSourcesProjection } from "../../../lib/saved-chat-sources";
import type { useWorkspaceState } from "./useWorkspaceState";
import { WorkspaceFilesTree, type WorkspaceFilesTreeProps } from "./WorkspaceFilesTree";
import { WorkspaceSurfaceBody } from "./WorkspaceSurfaceBody";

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
      actions={{ files: openFiles, changes: state.openChanges }}
      onSearchFiles={files.repo || files.checkoutTurn ? openFiles : undefined}
    >
      {(tab, active) => {
        if (tab.kind === "environment") return environment.content;
        if (!active || !host.visible) return null;
        if (tab.kind === "changes") {
          return <ChangesPanel mode="modal" layout="stacked" changesRailPlacement="right" isChangesOpen={changesOpen}
            onToggleChanges={() => setChangesOpen((open) => !open)} />;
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
        return (
          <WorkspaceSurfaceBody
            reviewActive={false}
            reviewContent={null}
            selectedFile={content.kind === "file" ? content : null}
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
