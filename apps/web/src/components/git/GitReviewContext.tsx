import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type { EditArtifactIdentity } from "@repo/shared-types";
import { useRunContext } from "../../hooks/useRunContext";
import { useGitDiff } from "../../hooks/useGitDiff";
import { useReviewSourceState } from "../../hooks/useReviewSourceState";
import { useGitCommit } from "../../hooks/useGitCommit";
import { EMPTY_FILE_STATUSES } from "../../lib/empty-collections";
import { buildDiffFingerprint } from "@legioncode/client-ui";
import {
  GitReviewContext,
  type GitReviewContextValue,
  type GitReviewProviderProps,
} from "./GitReviewContextValue";
import { buildReviewDiffSourceKey } from "./reviewDiffKeys";
import {
  collectStagedFilePaths,
  generateCommitMessage,
  mapArtifactFilesToStatus,
  matchesReviewedSelection,
  type ReviewedSelection,
} from "./reviewFileMappers";
import { useReviewCommentsState } from "./useReviewCommentsState";
import { useReviewDiffLoader } from "./useReviewDiffLoader";
import { useReviewFileSelection } from "./useReviewFileSelection";
import { useReviewStageActions } from "./useReviewStageActions";
import { useReviewTurnDiff } from "./useReviewTurnDiff";
import type { CanonicalTurnReviewSource } from "../../services/review/ReviewSourceResolver";

export function GitReviewProvider({
  children,
  isReviewOpen,
  onReviewOpenChange,
  isReviewActive = false,
  isReviewDataEnabled = true,
  isGitWorkspaceRecovering = false,
  canonicalTurnReview: providerCanonicalTurnReview = null,
  artifactIdentity = null,
  hostedSavedReviewKey,
  isSavedReviewSidebarVisible = false,
}: GitReviewProviderProps) {
  const { runId, sessionId } = useRunContext();
  const reviewTargetKey = JSON.stringify([runId, sessionId, hostedSavedReviewKey === undefined, hostedSavedReviewKey]);
  const [selectedCanonicalTurnReview, setSelectedCanonicalTurnReview] =
    useState<{
      key: string;
      source: CanonicalTurnReviewSource;
    } | null>(null);
  const canonicalTurnReview =
    selectedCanonicalTurnReview?.key === reviewTargetKey
      ? selectedCanonicalTurnReview.source
      : providerCanonicalTurnReview;
  const shouldLoadReviewData =
    canonicalTurnReview !== null ||
    (isReviewDataEnabled && (isReviewOpen || isReviewActive));
  const {
    diff: liveDiff,
    loading: liveDiffLoading,
    error: liveDiffError,
    fetch: fetchLiveDiff,
  } = useGitDiff(runId ?? undefined, sessionId ?? undefined);
  const {
    committing,
    error: commitError,
    errorState: commitErrorState,
    commit,
  } = useGitCommit(runId ?? undefined, sessionId ?? undefined);
  const [commitMessage, setCommitMessage] = useState("");
  const reviewSourceState = useReviewSourceState({
    runId: runId ?? undefined,
    sessionId: sessionId ?? undefined,
    canonicalTurnReview,
    defaultLiveGitEnabled: isReviewDataEnabled && (isReviewOpen || isReviewActive),
    explicitLiveGitEnabled: isReviewOpen || isReviewActive,
    artifactIdentity,
    enabled: shouldLoadReviewData,
  });
  const {
    gitStatus: {
      status,
      gitAvailable,
      loading: statusLoading,
      error: statusError,
      refetch,
    },
    artifactDiffState,
    promptArtifactSource,
    reviewScope,
    reviewSource,
    reviewSourceLoading,
    reviewSourceError,
    openLiveGitReviewSource,
    openPromptArtifactReviewSource,
    selectReviewScope,
  } = reviewSourceState;
  const {
    diff: artifactDiff,
    loading: artifactDiffLoading,
    error: artifactDiffError,
    fetch: fetchArtifactDiff,
  } = artifactDiffState;
  const liveGitFiles = status?.files ?? EMPTY_FILE_STATUSES;
  const reviewFiles = useMemo(
    () =>
      reviewSource.kind === "turn_diff"
        ? (canonicalTurnReview?.files ?? EMPTY_FILE_STATUSES)
        : reviewSource.kind === "prompt_artifact"
          ? mapArtifactFilesToStatus(promptArtifactSource?.files ?? [])
          : reviewSource.kind === "unavailable_saved_artifact" ? EMPTY_FILE_STATUSES : liveGitFiles,
    [
      canonicalTurnReview?.files,
      liveGitFiles,
      promptArtifactSource?.files,
      reviewSource.kind,
    ],
  );
  const turnDiffTurnId =
    reviewSource.kind === "turn_diff" ? reviewSource.turnId : null;
  const turnDiffEnabled = hostedSavedReviewKey === undefined || isReviewOpen || isSavedReviewSidebarVisible;
  const { fetchTurnDiff, result: turnDiffResult } = useReviewTurnDiff({
    targetKey: reviewTargetKey,
    turnId: turnDiffTurnId,
    hostedKey: hostedSavedReviewKey,
    enabled: turnDiffEnabled,
    source: canonicalTurnReview,
    files: reviewFiles,
  });
  const stagedFiles = useMemo(
    () => collectStagedFilePaths(status?.files ?? []),
    [status?.files],
  );
  const fileSelection = useReviewFileSelection({
    files: reviewFiles,
    stagedFiles,
    reviewSourceKind: reviewSource.kind,
    fetchLiveDiff,
    fetchArtifactDiff,
    fetchTurnDiff,
  });
  const { setSelectedFilePath } = fileSelection;
  useLayoutEffect(() => {
    if (turnDiffTurnId !== null) setSelectedFilePath(null);
  }, [reviewTargetKey, setSelectedFilePath, turnDiffTurnId]);
  const currentTurnDiff = turnDiffResult?.path === fileSelection.activeSelectedFilePath ? turnDiffResult : null;
  const turnDiffError = currentTurnDiff ? currentTurnDiff.error : canonicalTurnReview?.error ?? null;
  const diff =
    reviewSource.kind === "turn_diff"
      ? (currentTurnDiff?.diff ?? null)
      : reviewSource.kind === "prompt_artifact"
        ? artifactDiff
        : reviewSource.kind === "unavailable_saved_artifact" ? null : liveDiff;
  const activeDiffLoading =
    reviewSource.kind === "turn_diff"
      ? (currentTurnDiff?.loading ?? false)
      : reviewSource.kind === "prompt_artifact"
        ? artifactDiffLoading
        : reviewSource.kind === "unavailable_saved_artifact" ? reviewSourceLoading : liveDiffLoading;
  const activeDiffError =
    reviewSource.kind === "turn_diff"
      ? turnDiffError
      : reviewSource.kind === "prompt_artifact"
        ? artifactDiffError
        : reviewSource.kind === "unavailable_saved_artifact" ? reviewSourceError : liveDiffError;
  const diffLoading =
    reviewSource.kind === "turn_diff"
      ? (currentTurnDiff?.loading ?? false)
      : reviewSource.kind === "prompt_artifact"
        ? artifactDiffLoading || reviewSourceLoading
        : reviewSource.kind === "unavailable_saved_artifact" ? reviewSourceLoading : liveDiffLoading;
  const diffError =
    reviewSource.kind === "turn_diff"
      ? turnDiffError
      : reviewSource.kind === "prompt_artifact"
        ? (artifactDiffError ?? reviewSourceError)
        : reviewSource.kind === "unavailable_saved_artifact" ? reviewSourceError : liveDiffError;
  const currentDiffFingerprint = useMemo(
    () => (diff ? buildDiffFingerprint(diff) : null),
    [diff],
  );
  const commentsState = useReviewCommentsState({
    runId,
    sessionId,
    selectedFilePath: fileSelection.activeSelectedFilePath,
    diff,
    currentDiffFingerprint,
  });
  const stageActions = useReviewStageActions({
    canMutateGit: reviewSource.kind === "live_git",
    runId,
    sessionId,
    files: status?.files ?? [],
    stagedFiles,
    selectedFilePath: fileSelection.activeSelectedFilePath,
    fetchLiveDiff,
    refetch,
  });
  const reviewDiffSourceKey = buildReviewDiffSourceKey({
    reviewSource,
    artifactId: promptArtifactSource?.artifactId,
  });
  useReviewDiffLoader({
    sourceKey: reviewSource.kind === "turn_diff"
      ? JSON.stringify([reviewDiffSourceKey, reviewTargetKey, turnDiffEnabled])
      : reviewDiffSourceKey,
    selectedPath: fileSelection.activeSelectedFilePath,
    staged: fileSelection.activeSelectedFilePath
      ? stagedFiles.has(fileSelection.activeSelectedFilePath)
      : false,
    enabled: shouldLoadReviewData && (reviewSource.kind !== "turn_diff" || turnDiffEnabled),
    diff,
    diffLoading: activeDiffLoading,
    diffError: activeDiffError,
    reviewSourceKind: reviewSource.kind,
    fetchLiveDiff,
    fetchArtifactDiff,
    fetchTurnDiff,
  });
  const openLiveGitReview = useCallback((): void => {
    openLiveGitReviewSource();
    fileSelection.setSelectedFilePath(null);
    onReviewOpenChange(true);
  }, [fileSelection, onReviewOpenChange, openLiveGitReviewSource]);
  const selectPromptArtifactReview = useCallback(
    (
      artifactId: string,
      assistantMessageId?: string,
      identity?: EditArtifactIdentity,
    ): void => {
      openPromptArtifactReviewSource(artifactId, assistantMessageId, identity);
      fileSelection.setSelectedFilePath(null);
    },
    [fileSelection, openPromptArtifactReviewSource],
  );
  const openPromptArtifactReview = useCallback(
    (
      artifactId: string,
      assistantMessageId?: string,
      identity?: EditArtifactIdentity,
    ): void => {
      selectPromptArtifactReview(artifactId, assistantMessageId, identity);
      onReviewOpenChange(true);
    },
    [onReviewOpenChange, selectPromptArtifactReview],
  );
  const setReviewScope = useCallback(
    (scope: Parameters<typeof selectReviewScope>[0]): void => {
      selectReviewScope(scope);
      fileSelection.setSelectedFilePath(null);
    },
    [fileSelection, selectReviewScope],
  );
  const selectCanonicalTurnReview = useCallback(
    (source: CanonicalTurnReviewSource) => {
      setSelectedCanonicalTurnReview({ key: reviewTargetKey, source });
      selectReviewScope("turn-diff");
      if (
        reviewSource.kind === "turn_diff" &&
        reviewSource.turnId === source.turnId
      ) {
        return;
      }
      fileSelection.setSelectedFilePath(null);
    },
    [fileSelection, reviewSource, reviewTargetKey, selectReviewScope, setSelectedCanonicalTurnReview],
  );
  const openReview = useCallback(
    (path?: string): void => {
      onReviewOpenChange(true);
      if (path) {
        void fileSelection.selectFilePath(path, stagedFiles.has(path));
        return;
      }

      fileSelection.selectFirstFile();
    },
    [fileSelection, onReviewOpenChange, stagedFiles],
  );
  const closeReview = useCallback((): void => {
    onReviewOpenChange(false);
  }, [onReviewOpenChange]);
  const submitCommit = useCallback(
    async (selection: ReviewedSelection, identityOverride?: {
      authorName?: string;
      authorEmail?: string;
    }): Promise<boolean> => {
      if (reviewSource.kind !== "live_git") {
        stageActions.setStageError("Canonical turn review is read-only.");
        return false;
      }
      if (statusLoading || statusError || !matchesReviewedSelection(selection, status, stagedFiles)) {
        stageActions.setStageError("Review the current staged files before committing.");
        return false;
      }

      stageActions.setStageError(null);
      const files = Array.from(selection.paths);
      const message = commitMessage.trim() ||
        generateCommitMessage(status?.files.filter(file => selection.paths.has(file.path)) ?? []);
      const committed = await commit({ ...identityOverride, message, files });
      if (!committed) {
        // A guard rejection may mean the staged selection is now mixed.
        await refetch("after-mutation");
        return false;
      }

      setCommitMessage("");
      fileSelection.setSelectedFilePath(null);
      await refetch("after-mutation");
      return true;
    },
    [
      commit,
      commitMessage,
      fileSelection,
      refetch,
      reviewSource.kind,
      setCommitMessage,
      stagedFiles,
      stageActions,
      status,
      statusError,
      statusLoading,
    ],
  );
  const forceRefetch = useCallback(async (): Promise<void> => {
    await refetch(true);
  }, [refetch]);
  const contextValue: GitReviewContextValue = {
    readTurnFile: reviewSource.kind === "turn_diff" ? currentTurnDiff?.readTurnFile : undefined,
    status,
    gitAvailable,
    statusLoading,
    isGitWorkspaceRecovering,
    statusError,
    diff,
    diffError,
    stageError: stageActions.stageError,
    commitError,
    commitErrorCode: commitErrorState?.code ?? null,
    commitErrorMetadata: commitErrorState?.metadata ?? null,
    diffLoading,
    committing,
    isReviewOpen,
    selectedFile: fileSelection.selectedFile,
    reviewFiles,
    stagedFiles,
    commitMessage,
    ...commentsState,
    currentDiffFingerprint,
    reviewScope,
    setReviewScope,
    reviewSource,
    reviewSourceLoading,
    reviewSourceError:
      reviewSource.kind === "turn_diff"
        ? (canonicalTurnReview?.error ?? null)
        : reviewSourceError,
    canonicalReviewAvailable: canonicalTurnReview !== null,
    openReview,
    openPromptArtifactReview,
    selectPromptArtifactReview,
    openLiveGitReview,
    selectCanonicalTurnReview,
    closeReview,
    selectFile: fileSelection.selectFile,
    toggleFileStaged: stageActions.toggleFileStaged,
    stageAll: stageActions.stageAll,
    unstageAll: stageActions.unstageAll,
    createBranch: stageActions.createBranch,
    pushBranch: stageActions.pushBranch,
    submitCommit,
    setCommitMessage,
    refetch: forceRefetch,
  };

  return (
    <GitReviewContext.Provider value={contextValue}>
      {children}
    </GitReviewContext.Provider>
  );
}
