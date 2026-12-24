import { useMemo } from "react";
import { ThreadSidebar, useSetupChatIds, type SettingsSection, type ThreadSidebarProps } from "@legioncode/client-ui";
import { sidebarChatParents, type AppServerClient, type HostedSessionPullRequestsResponse } from "@legioncode/sdk";
import type {
  AgentSession,
  SessionHydrationStatus,
} from "../../hooks/useSessionManager";
import { privateChatLink } from "../../lib/privateChatLink";
import { PROJECTLESS_SELECTION_ID, projectAgentSessionsForSidebar } from "../../lib/session-sidebar-selectors";


interface AgentSidebarProps {
  sessions: AgentSession[];
  setupClient: AppServerClient | null;
  visible?: boolean;
  repositories: string[];
  repositoryLabels?: Readonly<Record<string, string>>;
  hiddenRepositoryIds?: readonly string[];
  activeSessionId: string | null;
  hydrationStatus?: SessionHydrationStatus;
  onSelect: (id: string) => void;
  onCreate: (repo?: string) => Promise<string | undefined>;
  onPin?: (id: string, source?: "drop") => void | Promise<void>;
  onUnpin?: (id: string, source?: "drop") => void | Promise<void>;
  onMarkRead: (id: string) => Promise<void>;
  onArchive: (id: string) => void | Promise<void>;
  onUnarchive?: (id: string) => void | Promise<void>;
  onActivityReview?: ThreadSidebarProps["onActivityReview"];
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onRemoveRepository?: (repo: string) => void;
  onRenameRepository?: (oldName: string, newName: string) => void;
  onClose?: () => void;
  onAddRepository: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  pullRequestsBySessionId?: ReadonlyMap<string, HostedSessionPullRequestsResponse>;
  onVisibleSelectionChange?: (selectionId: string, visible: boolean) => void;
  onPreviewSelectionChange?: (selectionId: string | null) => void;
}

export function AgentSidebar({
  sessions,
  setupClient,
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
  onMarkRead,
  onArchive,
  onUnarchive,
  onActivityReview,
  onRenameSession,
  onRemoveRepository,
  onRenameRepository,
  onClose,
  onAddRepository,
  onOpenSettings,
  pullRequestsBySessionId,
  onVisibleSelectionChange,
  onPreviewSelectionChange,
}: AgentSidebarProps): React.ReactElement {
  const setupChatIds = useSetupChatIds(setupClient, sessions);
  const chatLinks = useMemo(() => new Map(sessions.map(session => [session.id, privateChatLink(session)])), [sessions]);
  const parents = useMemo(() => sidebarChatParents(sessions.flatMap(session =>
    session.hostedWorker?.id === session.id ? [session.hostedWorker] : [])), [sessions]);
  const model = useMemo(
    () =>
      projectAgentSessionsForSidebar({
        sessions,
        setupChatIds,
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
      setupChatIds,
    ],
  );


  return (
    <ThreadSidebar
      platform="web"
      chatLinks={chatLinks}
      chatParents={parents}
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
      onCreateInSection={async place => {
        const id = await onCreate();
        if (!id) throw new Error("Chat creation was not confirmed.");
        place(id, "hosted");
      }}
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
      onMarkRead={onMarkRead}
      onArchive={(selectionId) => onArchive(selectionId)}
      onPin={onPin}
      onUnpin={onUnpin}
      onUnarchive={(selectionId) => onUnarchive?.(selectionId)}
      onRenameSession={onRenameSession}
      pullRequestsBySessionId={pullRequestsBySessionId}
      onVisibleSelectionChange={onVisibleSelectionChange}
      onPreviewSelectionChange={onPreviewSelectionChange}
      onClose={onClose}
      onOpenSettings={onOpenSettings}
    />
  );
}
