import { ReviewFileStack } from "./ReviewFileStack.js";
import { ReviewPanelLayout } from "./ReviewPanelLayout.js";
import { useChangesPanelViewState } from "./useChangesPanelViewState.js";
import { useDevicePreferences } from "../settings/devicePreferences.js";
import type { ReviewCommentContext } from "./reviewComments.js";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DesktopChangesToolbar, type DesktopReviewScopeControls } from "./DesktopChangesToolbar.js";
import type { DesktopComparisonControls } from "./DesktopComparisonRefPicker.js";
import { DesktopChangedFilesTree } from "./DesktopChangedFilesTree.js";
import { isReviewTestFile } from "./desktop-diff-display.js";
import type { DiffCommentThread } from "./DesktopDiffComment.js";
import { useDesktopDiffFind, type SearchableDiff } from "./DesktopDiffFind.js";

export { DesktopTreeExpansionButton } from "./DesktopTreeExpansionButton.js";

export interface ReviewDraftBinding {
  reviewComments: readonly ReviewCommentContext[];
  addReview(comments: readonly ReviewCommentContext[]): boolean;
  remove(ids: readonly string[]): void;
}

export interface ReviewPresentationControls {
  isReviewVisible?: boolean;
  reviewDraft?: ReviewDraftBinding;
  isChangesOpen: boolean;
  onToggleChanges: () => void;
}

const noFiles: DesktopReviewFile[] = [];
const noThreads: readonly DiffCommentThread[] = [];

const loadDiffSurface = () => import("./DesktopDiffSurface.js");
const DiffScroll = lazy(async () => ({ default: (await loadDiffSurface()).DesktopDiffScroll }));
const DiffPatch = lazy(async () => ({ default: (await loadDiffSurface()).DesktopDiffPatch }));

function renderDiffScroll(children: ReactNode, className: string) {
  return (
    <Suspense fallback={<div className={`desktop-diff-scroll ${className}`}><div>{children}</div></div>}>
      <DiffScroll className={className}>{children}</DiffScroll>
    </Suspense>
  );
}

export type { DesktopReviewSource, DesktopReviewScopeControls } from "./DesktopChangesToolbar.js";
export type DesktopReviewFile = Omit<FileStatus, "additions" | "deletions"> & {
  additions: number | null;
  deletions: number | null;
};

/** Presentation only; saved Turn and live workspace adapters retain separate read owners. */
export function DesktopReviewPresentation({
  controls,
  scopeControls,
  canonicalTurn = false,
  files = noFiles,
  selectedFile = null,
  onSelectFile = () => {},
  diff = null,
  diffSections,
  getSearchPatches,
  onSearchOpen,
  searchLoading = false,
  message,
  error = false,
  onRetry,
  onRefresh,
  emptyLabel = "No changes",
  missingDiffLabel,
  comparison,
  checkoutBranch,
  repositoryTotals,
  notice,
  fullContext = false,
  truncated = false,
}: {
  controls: ReviewPresentationControls;
  scopeControls?: DesktopReviewScopeControls;
  canonicalTurn?: boolean;
  files?: DesktopReviewFile[];
  selectedFile?: DesktopReviewFile | null;
  onSelectFile?: (file: DesktopReviewFile | null) => void;
  diff?: DiffContent | null;
  diffSections?: readonly { label: string; diff: DiffContent }[];
  getSearchPatches?: (paths: readonly string[]) => readonly SearchableDiff[];
  onSearchOpen?: () => void;
  searchLoading?: boolean;
  message?: string;
  error?: boolean;
  onRetry?: () => void;
  onRefresh?: () => void;
  emptyLabel?: string;
  missingDiffLabel?: string;
  comparison?: DesktopComparisonControls;
  checkoutBranch?: string;
  repositoryTotals?: { additions: number; deletions: number } | null;
  notice?: string;
  fullContext?: boolean;
  truncated?: boolean;
}) {
  const viewState = useChangesPanelViewState();
  const preferences = useDevicePreferences();
  const [hideTests, setHideTests] = useState(preferences.hideTests);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(preferences.ignoreWhitespace);
  useEffect(() => setHideTests(preferences.hideTests), [preferences.hideTests]);
  useEffect(() => setIgnoreWhitespace(preferences.ignoreWhitespace), [preferences.ignoreWhitespace]);
  const [threadsByPatch, setThreadsByPatch] = useState(new Map<string, DiffCommentThread[]>());
  const lastPath = useRef<string | null>(null);
  useEffect(() => { if (controls.isReviewVisible) void loadDiffSurface(); }, [controls.isReviewVisible]);
  const scope = scopeControls ?? { value: "latest-turn", onChange: () => {}, availableScopes: ["latest-turn"] } satisfies DesktopReviewScopeControls;
  const visibleFiles = useMemo(() => hideTests ? files.filter((file) => !isReviewTestFile(file.path)) : files, [files, hideTests]);
  const hasVisibleFiles = visibleFiles.length > 0;
  const visibleSelection = selectedFile && visibleFiles.some((file) => file.path === selectedFile.path) ? selectedFile : null;
  const selectFile = useCallback((file: DesktopReviewFile) => {
    lastPath.current = file.path;
    onSelectFile(file);
  }, [onSelectFile]);
  const toggleDiff = () => {
    if (visibleSelection) onSelectFile(null);
    else {
      const next = visibleFiles.find((file) => file.path === lastPath.current) ?? visibleFiles[0];
      if (next) selectFile(next);
    }
  };
  const countedFiles = visibleFiles.filter((file) => file.additions !== null && file.deletions !== null);
  const counts = repositoryTotals === null ? null : repositoryTotals ? { ...repositoryTotals, partial: false } : countedFiles.length ? {
    ...countedFiles.reduce((total, file) => ({
      additions: total.additions + (file.additions ?? 0),
      deletions: total.deletions + (file.deletions ?? 0),
    }), { additions: 0, deletions: 0 }),
    partial: countedFiles.length < visibleFiles.length,
  } : null;
  const filteredEmptyLabel = hideTests && visibleFiles.length === 0 && files.length > 0 ? "Test files are hidden." : emptyLabel;

  const patchKeys = useMemo(() => {
    const key = (patch: DiffContent, section = "") =>
      JSON.stringify([section, patch]);
    return new Map([
      ...(diff ? [[diff, key(diff)] as const] : []),
      ...(diffSections?.map(({ diff, label }) => [diff, key(diff, label)] as const) ?? []),
    ]);
  }, [diff, diffSections]);
  const searchPaths = useMemo(() => visibleFiles.map(({ path }) => path), [visibleFiles]);
  const searchPatches = useCallback((): readonly SearchableDiff[] => {
    if (getSearchPatches) return getSearchPatches(searchPaths);
    if (!visibleSelection) return [];
    const path = visibleSelection.path;
    if (diffSections) return diffSections.map((section) => ({ path, section: section.label, diff: section.diff }));
    return diff ? [{ path, diff }] : [];
  }, [getSearchPatches, searchPaths, visibleSelection, diffSections, diff]);
  const find = useDesktopDiffFind(searchPatches, ignoreWhitespace, searchLoading);
  const lastSearchMatch = useRef<string>(undefined);
  const searchPath = find.match?.path;
  const searchTarget = find.match ? JSON.stringify(find.match) : undefined;
  useEffect(() => {
    if (lastSearchMatch.current === searchTarget) return;
    lastSearchMatch.current = searchTarget;
    const file = visibleFiles.find(({ path }) => path === searchPath);
    if (file && file.path !== visibleSelection?.path) selectFile(file);
  }, [searchPath, searchTarget, visibleFiles, visibleSelection?.path, selectFile]);
  const openFind = () => { onSearchOpen?.(); find.show(); };
  const reviewDraft = controls.reviewDraft;
  const queuedIds = useMemo(() => new Set(reviewDraft?.reviewComments.map(({ id }) => id)), [reviewDraft?.reviewComments]);
  const renderDiff = (patch: DiffContent, section?: string) => {
    const key = patchKeys.get(patch)!;
    return <DiffPatch
      key={key}
      diff={patch}
      split={viewState.diffLayout === "split"}
      wordWrap={viewState.wordWrap}
      ignoreWhitespace={ignoreWhitespace}
      fullContext={fullContext}
      searchMatch={find.match && find.match.path === visibleSelection?.path && find.match.section === section ? find.match : undefined}
      threads={threadsByPatch.get(key) ?? noThreads}
      queuedIds={queuedIds}
      onRemoveDraft={reviewDraft?.remove}
      onQueueNotes={reviewDraft && ((thread, notes) => {
        const lineSide = thread.side === "deletions" ? "old" : "new";
        const lineNumber = lineSide === "old" ? "oldLineNumber" : "newLineNumber";
        let linePreview: string | undefined;
        for (const hunk of patch.hunks) {
          const line = hunk.lines.find((row) => row[lineNumber] === thread.lineNumber);
          if (line) { linePreview = line.content.trim().slice(0, 240); break; }
        }
        const filePath = lineSide === "old" ? patch.oldPath : patch.newPath;
        return reviewDraft.addReview(notes.map(({ id, body, createdAt }): ReviewCommentContext => ({
          id, filePath, line: thread.lineNumber, lineSide, linePreview, note: body, createdAt,
        })));
      })}
      onThreadChange={(thread) => setThreadsByPatch((previous) => {
        const next = new Map(previous);
        const others = (previous.get(key) ?? []).filter(({ side, lineNumber }) =>
          side !== thread.side || lineNumber !== thread.lineNumber);
        if (thread.notes.length) others.push(thread);
        if (others.length) next.set(key, others);
        else next.delete(key);
        return next;
      })}
    />;
  };
  return (
    <div className="lc-review-presentation h-full min-h-0" onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f" && hasVisibleFiles) {
        event.preventDefault();
        openFind();
      }
    }}>
    <ReviewPanelLayout
      mode="modal"
      layout="stacked"
      canonicalTurn={canonicalTurn}
      isChangesOpen={hasVisibleFiles && controls.isChangesOpen}
      changesRailPlacement="right"
      changesRailClassName="desktop-changes-review-rail"
      toolbar={
        <>
          <DesktopChangesToolbar scope={scope} comparison={comparison} checkoutBranch={checkoutBranch} counts={counts}
            layout={viewState.diffLayout} onLayout={viewState.setDiffLayout}
            treeOpen={controls.isChangesOpen} onToggleTree={controls.onToggleChanges} onRefresh={onRefresh}
            wordWrap={viewState.wordWrap} onToggleWrap={() => viewState.setWordWrap(!viewState.wordWrap)}
            collapsed={!visibleSelection} hasVisibleFiles={hasVisibleFiles} onToggleDiff={toggleDiff}
            ignoreWhitespace={ignoreWhitespace} onToggleWhitespace={() => setIgnoreWhitespace(!ignoreWhitespace)}
            onFind={openFind} findOpen={find.open}
            hideTests={hideTests} onToggleTests={() => {
              if (!hideTests && selectedFile && isReviewTestFile(selectedFile.path)) onSelectFile(null);
              setHideTests(!hideTests);
            }} />
          {find.bar}
          {notice ? <p className="px-3 py-1 text-xs text-zinc-400" role="status">{notice}</p> : null}
        </>
      }
      changesList={
        <DesktopChangedFilesTree
          key={files.length > 0 ? "loaded" : "empty"}
          files={visibleFiles}
          truncated={truncated}
          showCount={!message || hasVisibleFiles}
          selectedPath={visibleSelection?.path ?? null}
          onSelect={selectFile}
          emptyLabel={message ?? filteredEmptyLabel}
        />
      }
    >
      {message ? (
        <div role={error ? "alert" : "status"} className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-sm text-zinc-500">
          <p>{message}</p>
          {onRetry ? <button type="button" onClick={onRetry}>Retry</button> : null}
        </div>
      ) : (
        <ReviewFileStack
          files={visibleFiles}
          selectedFile={visibleSelection}
          emptyLabel={filteredEmptyLabel}
          onSelectFile={selectFile}
          onToggleFile={(file) => file.path === visibleSelection?.path ? onSelectFile(null) : selectFile(file)}
          allCollapsed={!visibleSelection}
          renderScrollContainer={renderDiffScroll}
          revealSelection
        >
          {visibleSelection && diffSections ? (
            diffSections.map((section) => (
              <section key={section.label} aria-label={section.label}>
                <p className="border-b border-zinc-800 px-4 py-2 text-xs text-zinc-400">{section.label}</p>
                {renderDiff(section.diff, section.label)}
              </section>
            ))
          ) : visibleSelection && diff ? (
            <div key={visibleSelection.path}>{renderDiff(diff)}</div>
          ) : (
            <p role="status" className="flex flex-1 items-center justify-center p-4 text-sm text-zinc-500">
              {missingDiffLabel ?? emptyLabel}
              {onRetry ? <button type="button" className="ml-2" onClick={onRetry}>Retry</button> : null}
            </p>
          )}
        </ReviewFileStack>
      )}
    </ReviewPanelLayout>
    </div>
  );
}
