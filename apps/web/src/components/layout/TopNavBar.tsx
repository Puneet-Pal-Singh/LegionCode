import { motion } from "framer-motion";
import { WorkspaceReviewControls, WorkspaceTopBar } from "@legioncode/client-ui";
import { OpenDropdown } from "../navigation/OpenDropdown";
import { GitHubLoginButton } from "../auth/GitHubLoginButton";
import { privateChatLink } from "../../lib/privateChatLink";
import type { AgentSession } from "../../types/session";
import { TopEnvironmentSummary } from "../navigation/TopEnvironmentSummary";
import type { TopEnvironmentSummaryProps } from "../navigation/TopEnvironmentSummary";

interface TopNavBarProps {
  onOpenIde?: (ide: string) => void;
  isRightSidebarOpen?: boolean;
  onToggleRightSidebar?: () => void;
  threadTitle?: string;
  taskTitle?: string;
  activeSession?: AgentSession | null;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onPinSession?: () => Promise<void>;
  onUnpinSession?: () => Promise<void>;
  onArchiveSession?: () => Promise<void>;
  isAuthenticated?: boolean;
  onConnectGitHub?: () => void;
  environmentSummary?: TopEnvironmentSummaryProps;
  isMobile?: boolean;
}

export function TopNavBar(props: TopNavBarProps) {
  const session = props.activeSession;
  return (
    <motion.div
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="flex min-w-0 flex-1 items-center"
    >
      <WorkspaceTopBar
        title={props.activeSession ? props.taskTitle ?? props.threadTitle : "New thread"}
        projectName={props.activeSession ? props.activeSession.repository?.split("/").at(-1) ?? props.environmentSummary?.repo?.name ?? null : props.environmentSummary?.repo?.name ?? null}
        threadActions={session ? {
          id: session.id,
          platform: "web",
          link: privateChatLink(session),
          pinned: Boolean(session.pinnedAt),
          rename: props.onRenameSession ? title => props.onRenameSession!(session.id, title) : undefined,
          togglePin: session.archivedAt ? undefined : session.pinnedAt ? props.onUnpinSession : props.onPinSession,
          archive: session.archivedAt ? undefined : props.onArchiveSession,
        } : undefined}
        actions={<TopNavActions {...props} />}
      />
    </motion.div>
  );
}

function TopNavActions({
  activeSession,
  onOpenIde,
  isRightSidebarOpen = false,
  onToggleRightSidebar,
  isAuthenticated = false,
  onConnectGitHub,
  environmentSummary,
  isMobile = false,
}: Pick<
  TopNavBarProps,
  | "activeSession"
  | "onOpenIde"
  | "isRightSidebarOpen"
  | "onToggleRightSidebar"
  | "isAuthenticated"
  | "onConnectGitHub"
  | "environmentSummary"
  | "isMobile"
>) {
  return (
    <div
      data-testid="top-nav-actions"
      className="flex shrink-0 items-center gap-2"
    >
      {!isAuthenticated && onConnectGitHub ? (
        <GitHubLoginButton
          onClick={onConnectGitHub}
          size="sm"
          variant="secondary"
        />
      ) : null}
      {!isMobile ? (
        <OpenDropdown onSelect={onOpenIde} disabled={!onOpenIde} />
      ) : null}
      {environmentSummary ? (
        <TopEnvironmentSummary key={activeSession?.id} {...environmentSummary} />
      ) : null}
      {!isRightSidebarOpen ? (
        <WorkspaceReviewControls
          onToggleRightSidebar={onToggleRightSidebar}
        />
      ) : null}
    </div>
  );
}
