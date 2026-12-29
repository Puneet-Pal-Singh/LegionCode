import type { Repository } from "../../services/GitHubService";
import type { HostedSessionPullRequestsResponse } from "@legioncode/sdk";
import type { SavedChatSourcesProjection } from "../../lib/saved-chat-sources";
import { EnvironmentSummaryMenu } from "../layout/workspace/EnvironmentSummaryMenu";

export interface TopEnvironmentSummaryProps {
  repo: Repository | null;
  branch: string;
  cloudName?: string | null;
  pullRequestResult?: HostedSessionPullRequestsResponse;
  onRetryPullRequests?: () => void;
  savedSources?: SavedChatSourcesProjection;
  onBranchChange?: (branch: string) => void;
  onOpenChanges?: () => void;
  onOpenCommit?: () => void;
  onOpenSources?: () => void;
  onOpen?: () => void;
}

export function TopEnvironmentSummary({
  repo,
  branch,
  cloudName,
  pullRequestResult,
  onRetryPullRequests,
  savedSources,
  onBranchChange,
  onOpenChanges,
  onOpenCommit,
  onOpenSources,
  onOpen,
}: TopEnvironmentSummaryProps) {
  return (
    <EnvironmentSummaryMenu
      location={{ kind: "cloud", name: cloudName || repo?.name || "Cloud" }}
      repo={repo}
      branch={branch || repo?.default_branch || "main"}
      pullRequestResult={pullRequestResult}
      onRetryPullRequests={onRetryPullRequests}
      savedSources={savedSources}
      onBranchChange={onBranchChange}
      onOpenChanges={onOpenChanges}
      onOpenCommit={onOpenCommit}
      onOpenSources={onOpenSources}
      onOpen={onOpen}
    />
  );
}
