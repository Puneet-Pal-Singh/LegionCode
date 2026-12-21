import { useCallback, useState } from "react";
import { useCloudReviewSources } from "@legioncode/client-ui";
import { DesktopReviewPresentation } from "@legioncode/client-ui/review";
import { useGitReview } from "../../git/useGitReview";

// Use Web's scoped review data and keep the full-screen commit flow separate.
export function SidebarChanges({ open, toggle }: { open: boolean; toggle: () => void }) {
  const review = useGitReview();
  const repositories = useCloudReviewSources(true);
  const { reviewSource: source, reviewFiles: files, selectedFile, selectFile, readTurnFile } = review;
  const live = source.kind === "live_git";
  const [collapsed, setCollapsed] = useState<string | null>(null);
  const selection = JSON.stringify([source.kind, source.kind === "turn_diff" ? source.turnId :
    source.kind === "prompt_artifact" ? source.artifactId : null, selectedFile?.path]);
  const loading = live ? review.statusLoading || review.isGitWorkspaceRecovering : review.reviewSourceLoading;
  const error = live ? review.statusError : review.reviewSourceError;
  const message = error || (!files.length && loading ? "Loading changes…" :
    live && !review.gitAvailable ? "Git changes are unavailable for this workspace." : undefined);
  const search = useCallback((paths: readonly string[]) => paths.flatMap(path => {
    const diff = readTurnFile?.(path);
    return diff ? [{ path, diff }] : [];
  }), [readTurnFile]);
  const refresh = () => {
    if (live) void review.refetch();
    else if (selectedFile) selectFile(selectedFile);
  };

  return <div className="h-full min-h-0">
    <DesktopReviewPresentation
      controls={{ isReviewVisible: true, isChangesOpen: open, onToggleChanges: toggle }}
      scopeControls={{
        repositories,
        value: live ? "git-changes" : "latest-turn",
        availableScopes: ["latest-turn", "git-changes"],
        onChange: scope => {
          setCollapsed(null);
          review.setReviewScope(scope === "git-changes" ? scope :
            review.canonicalReviewAvailable ? "turn-diff" : "prompt-artifact");
        },
      }}
      canonicalTurn={source.kind === "turn_diff"}
      files={files}
      selectedFile={collapsed === selection ? null : selectedFile}
      onSelectFile={file => {
        setCollapsed(file ? null : selection);
        const target = file && files.find(candidate => candidate.path === file.path);
        if (target) selectFile(target);
      }}
      diff={review.diff}
      getSearchPatches={readTurnFile ? search : undefined}
      searchLoading={review.diffLoading}
      message={message}
      error={Boolean(error || review.diffError)}
      onRefresh={live ? refresh : undefined}
      onRetry={(live && error) || (review.diffError && selectedFile) ? refresh : undefined}
      missingDiffLabel={review.diffError || (review.diffLoading ? "Loading changes…" : "Diff unavailable")}
      emptyLabel={live ? "No uncommitted changes." : repositories?.emptyLabel ?? "No saved changes in this reply."}
    />
  </div>;
}
