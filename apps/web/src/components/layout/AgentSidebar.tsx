import { useMemo } from "react";
import { ThreadSidebar, type ThreadSidebarProps } from "@legioncode/client-ui";
import type { HostedSessionPullRequestsResponse } from "@legioncode/sdk";
import type {
  AgentSession,
  SessionHydrationStatus,
} from "../../hooks/useSessionManager";
import { PROJECTLESS_SELECTION_ID, projectAgentSessionsForSidebar } from "../../lib/session-sidebar-selectors";
import {
  SidebarAccountMenu,
  type SidebarAccountUser,
} from "./SidebarAccountMenu";

interface AgentSidebarProps {
  sessions: AgentSession[];
  visible?: boolean;
  repositories: string[];
  repositoryLabels?: Readonly<Record<string, string>>;
  hiddenRepositoryIds?: readonly string[];
  activeSessionId: string | null;
  hydrationStatus?: SessionHydrationStatus;
  onSelect: (id: string) => void;
  onCreate: (repo?: string) => void;
  onPin?: (id: string) => void | Promise<void>;
  onUnpin?: (id: string) => void | Promise<void>;
  onArchive: (id: string) => void | Promise<void>;
  onUnarchive?: (id: string) => void | Promise<void>;
  onActivityReview?: ThreadSidebarProps["onActivityReview"];
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onRemoveRepository?: (repo: string) => void;
  onRenameRepository?: (oldName: string, newName: string) => void;
  onClose?: () => void;
  onAddRepository: () => void;
  onOpenSettings: () => void;
  accountUser?: SidebarAccountUser | null;
  pullRequestsBySessionId?: ReadonlyMap<string, HostedSessionPullRequestsResponse>;
  onVisibleSelectionChange?: (selectionId: string, visible: boolean) => void;
  onPreviewSelectionChange?: (selectionId: string | null) => void;
  onLogout?: () => Promise<void>;
  width?: number;
}

export function AgentSidebar({
  sessions,
  visible = true,
  repositories,
  repositoryLabels = {},
  hiddenRepositoryIds = [],
  activeSessionId,
  hydrationStatus = "ready",
  onSelect,
  onCreate,
  onPin,
  onUnpin,
  onArchive,
  onUnarchive,
  onActivityReview,
  onRenameSession,
  onRemoveRepository,
  onRenameRepository,
  onClose,
  onAddRepository,
  onOpenSettings,
  accountUser,
  pullRequestsBySessionId,
  onVisibleSelectionChange,
  onPreviewSelectionChange,
  onLogout,
  width = 280,
}: AgentSidebarProps): React.ReactElement {
  const model = useMemo(
    () =>
      projectAgentSessionsForSidebar({
        sessions,
        repositories,
        repositoryLabels,
        hiddenRepositoryIds,
        activeSessionId,
        hydrationStatus,
      }),
    [
      activeSessionId,
      hiddenRepositoryIds,
      hydrationStatus,
      repositories,
      repositoryLabels,
      sessions,
    ],
  );
  const footer = (
    <SidebarAccountMenu
      user={accountUser}
      onOpenSettings={onOpenSettings}
      onLogout={onLogout}
    />
  );

  return (
    <ThreadSidebar
      model={model}
      visible={visible}
      onActivityReview={onActivityReview}
      recentWorkspaceSelectionId={PROJECTLESS_SELECTION_ID}
      onSelect={onSelect}
      onCreate={(workspaceSelectionId) =>
        onCreate(
          workspaceSelectionId === PROJECTLESS_SELECTION_ID
            ? undefined
            : workspaceSelectionId,
        )
      }
      onAddWorkspace={onAddRepository}
      canManageWorkspace={(workspaceSelectionId) =>
        workspaceSelectionId !== PROJECTLESS_SELECTION_ID
      }
      onRenameWorkspace={
        onRenameRepository
          ? (workspaceSelectionId, newLabel) => {
              onRenameRepository(workspaceSelectionId, newLabel);
            }
          : undefined
      }
      onRemoveWorkspace={
        onRemoveRepository
          ? (workspaceSelectionId) => {
              onRemoveRepository(workspaceSelectionId);
            }
          : undefined
      }
      onArchive={(selectionId) => onArchive(selectionId)}
      onPin={onPin}
      onUnpin={onUnpin}
      onUnarchive={(selectionId) => onUnarchive?.(selectionId)}
      onRenameSession={onRenameSession}
      pullRequestsBySessionId={pullRequestsBySessionId}
      onVisibleSelectionChange={onVisibleSelectionChange}
      onPreviewSelectionChange={onPreviewSelectionChange}
      onClose={onClose}
      footer={footer}
      width={width}
    />
  );
}
