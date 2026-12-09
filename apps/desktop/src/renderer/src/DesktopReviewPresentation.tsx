import {
  ChangesList,
  ReviewFileStack,
  ReviewPanelLayout,
  useChangesPanelViewState,
} from "@legioncode/client-ui";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import type { DesktopRightPanelControls } from "./DesktopRightPanel";
import { DesktopChangesToolbar, type DesktopReviewScopeControls } from "./DesktopChangesToolbar";
import { isReviewTestFile } from "./desktop-diff-display";

const DiffScroll = lazy(async () => ({ default: (await import("./DesktopDiffSurface")).DesktopDiffScroll }));
const DiffPatch = lazy(async () => ({ default: (await import("./DesktopDiffSurface")).DesktopDiffPatch }));

function renderDiffScroll(children: ReactNode, className: string) {
  return (
    <Suspense fallback={<p className="p-4 text-sm text-zinc-500" role="status">Loading diff viewer…</p>}>
      <DiffScroll className={className}>{children}</DiffScroll>
    </Suspense>
  );
}

export type { DesktopReviewSource, DesktopReviewScopeControls } from "./DesktopChangesToolbar";
type ReviewFile = Omit<FileStatus, "additions" | "deletions"> & {
  additions: number | null;
  deletions: number | null;
};

/** Presentation only; saved Turn and live workspace adapters retain separate read owners. */
export function DesktopReviewPresentation({
  controls,
  scopeControls,
  canonicalTurn = false,
  files = [],
  selectedFile = null,
  onSelectFile = () => {},
  diff = null,
  diffSections,
  message,
  error = false,
  onRetry,
  onRefresh,
  emptyLabel = "No changes",
  missingDiffLabel,
  comparisonBase,
  notice,
}: {
  controls: DesktopRightPanelControls;
  scopeControls?: DesktopReviewScopeControls;
  canonicalTurn?: boolean;
  files?: ReviewFile[];
  selectedFile?: ReviewFile | null;
  onSelectFile?: (file: ReviewFile) => void;
  diff?: DiffContent | null;
  diffSections?: readonly { label: string; diff: DiffContent }[];
  message?: string;
  error?: boolean;
  onRetry?: () => void;
  onRefresh?: () => void;
  emptyLabel?: string;
  missingDiffLabel?: string;
  comparisonBase?: string;
  notice?: string;
}) {
  const viewState = useChangesPanelViewState();
  const [hideTests, setHideTests] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const scope = scopeControls ?? { value: "latest-turn", onChange: () => {}, availableScopes: ["latest-turn"] } satisfies DesktopReviewScopeControls;
  const visibleFiles = useMemo(() => hideTests ? files.filter((file) => !isReviewTestFile(file.path)) : files, [files, hideTests]);
  const visibleSelection = selectedFile && visibleFiles.some((file) => file.path === selectedFile.path) ? selectedFile : null;
  useEffect(() => {
    if (hideTests && !visibleSelection && visibleFiles[0]) onSelectFile(visibleFiles[0]);
  }, [hideTests, visibleSelection, visibleFiles, onSelectFile]);
  const counts = visibleFiles.length && visibleFiles.every((file) => file.additions !== null && file.deletions !== null)
    ? visibleFiles.reduce((total, file) => ({
      additions: total.additions + (file.additions ?? 0),
      deletions: total.deletions + (file.deletions ?? 0),
    }), { additions: 0, deletions: 0 }) : null;
  const filteredEmptyLabel = hideTests && visibleFiles.length === 0 && files.length > 0 ? "Test files are hidden." : emptyLabel;

  const renderDiff = (patch: DiffContent) => (
    <DiffPatch diff={patch} split={viewState.diffLayout === "split"} wordWrap={viewState.wordWrap}
      ignoreWhitespace={ignoreWhitespace} />
  );
  return (
    <ReviewPanelLayout
      mode="modal"
      layout="stacked"
      canonicalTurn={canonicalTurn}
      isChangesOpen={controls.isChangesOpen}
      changesRailPlacement="right"
      changesRailClassName="desktop-changes-review-rail"
      toolbar={
        <>
          <DesktopChangesToolbar scope={scope} base={comparisonBase} counts={counts}
            layout={viewState.diffLayout} onLayout={viewState.setDiffLayout}
            treeOpen={controls.isChangesOpen} onToggleTree={controls.onToggleChanges} onRefresh={onRefresh}
            wordWrap={viewState.wordWrap} onToggleWrap={() => viewState.setWordWrap(!viewState.wordWrap)}
            collapsed={viewState.allDiffsCollapsed} onToggleDiff={viewState.toggleAllDiffs}
            ignoreWhitespace={ignoreWhitespace} onToggleWhitespace={() => setIgnoreWhitespace(!ignoreWhitespace)}
            hideTests={hideTests} onToggleTests={() => setHideTests(!hideTests)} />
          {notice ? <p className="px-3 py-1 text-xs text-zinc-400" role="status">{notice}</p> : null}
        </>
      }
      changesList={
        <ChangesList
          files={visibleFiles}
          selectedFile={visibleSelection}
          onSelectFile={onSelectFile}
          reviewScope="turn-diff"
          onReviewScopeChange={() => {}}
          showToolbar={false}
          searchable
          canonicalAvailable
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
          onSelectFile={onSelectFile}
          allCollapsed={viewState.allDiffsCollapsed}
          renderScrollContainer={renderDiffScroll}
          revealSelection
        >
          {visibleSelection && diffSections ? (
            diffSections.map((section) => (
              <section key={section.label} aria-label={section.label}>
                <p className="border-b border-zinc-800 px-4 py-2 text-xs text-zinc-400">{section.label}</p>
                {renderDiff(section.diff)}
              </section>
            ))
          ) : visibleSelection && diff ? (
            <div key={visibleSelection.path}>{renderDiff(diff)}</div>
          ) : (
            <p role="status" className="flex flex-1 items-center justify-center p-4 text-sm text-zinc-500">
              {missingDiffLabel ?? emptyLabel}
            </p>
          )}
        </ReviewFileStack>
      )}
    </ReviewPanelLayout>
  );
}
