import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import { ChangeStats } from "./DiffStatistics.js";
import { ChangedFilesCardHeader } from "./ChangedFilesCardHeader.js";
import {
  calculateChangedFileTotals,
  getFileStats,
  splitPathForDisplay,
} from "./diff-statistics.js";
import { InlineDiffViewer } from "./InlineDiffViewer.js";
import { useChangedFileDiffStates } from "./useChangedFileDiffStates.js";
import type { ChangedFileDiffState } from "./changed-files-types.js";

function needsDiffForCounts(file: FileStatus): boolean {
  return file.additions === 0 && file.deletions === 0;
}

export function ChangedFilesCard({
  files,
  loadFileDiff,
  onReviewOpen,
}: {
  files: FileStatus[];
  loadFileDiff?: (file: FileStatus) => Promise<DiffContent>;
  onReviewOpen?: () => void;
}) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  // Only missing line counts require a patch while a file is collapsed.
  const missingCounts = useMemo(() => files.filter(needsDiffForCounts), [files]);
  const diffStates = useChangedFileDiffStates(missingCounts, loadFileDiff);
  const totals = useMemo(() => calculateChangedFileTotals(files, diffStates), [files, diffStates]);
  const togglePath = (path: string) =>
    setExpandedPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  return (
    <div
      data-testid="completed-turn-review"
      className="mt-5 overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-950/65 shadow-[0_12px_30px_rgba(0,0,0,0.22)]"
    >
      <ChangedFilesCardHeader
        fileCount={files.length}
        totals={totals}
        isExpanded={isExpanded}
        onReviewOpen={onReviewOpen}
        onToggleExpanded={() => setIsExpanded(!isExpanded)}
      />
      {isExpanded && (
        <div className="divide-y divide-zinc-800/80">
          {files.map((file) => (
            <ChangedFileRow
              key={file.path}
              file={file}
              loadFileDiff={loadFileDiff}
              diffState={diffStates[file.path]}
              isExpanded={expandedPaths.has(file.path)}
              onToggle={() => togglePath(file.path)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ChangedFileRow({
  file,
  loadFileDiff,
  diffState,
  isExpanded,
  onToggle,
}: {
  file: FileStatus;
  loadFileDiff?: (file: FileStatus) => Promise<DiffContent>;
  diffState?: ChangedFileDiffState;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const name = splitPathForDisplay(file.path);
  return (
    <div className="border-b border-zinc-800/80 last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-900/80"
        aria-expanded={isExpanded}
        aria-label={`${isExpanded ? "Collapse" : "Expand"} changes for ${file.path}`}
      >
        <span className="min-w-0 flex-1 truncate font-mono text-sm text-zinc-400">
          {name.directory}
          <span className="font-semibold text-zinc-100">{name.name}</span>
        </span>
        <ChangeStats {...getFileStats(file, diffState)} />
        <span className="text-zinc-600" aria-hidden="true">
          {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </span>
      </button>
      {isExpanded && (needsDiffForCounts(file)
        ? <ChangedFileInlineDiff diffState={diffState} />
        : <ExpandedFileDiff file={file} loadFileDiff={loadFileDiff} />)}
    </div>
  );
}

function ExpandedFileDiff({ file, loadFileDiff }: {
  file: FileStatus;
  loadFileDiff?: (file: FileStatus) => Promise<DiffContent>;
}) {
  const files = useMemo(() => [file], [file]);
  const states = useChangedFileDiffStates(files, loadFileDiff);
  return <ChangedFileInlineDiff diffState={states[file.path]} />;
}

function ChangedFileInlineDiff({
  diffState,
}: {
  diffState?: ChangedFileDiffState;
}) {
  if (!diffState || diffState.loading)
    return (
      <div className="border-t border-zinc-800 px-4 py-4 text-sm text-zinc-500">
        Loading diff...
      </div>
    );
  if (diffState.error)
    return (
      <div className="border-t border-red-500/30 px-4 py-4 text-sm text-red-300">
        {diffState.error}
      </div>
    );
  if (!diffState.diff)
    return (
      <div className="border-t border-zinc-800 px-4 py-4 text-sm text-zinc-500">
        No diff available
      </div>
    );
  return <InlineDiffViewer diff={diffState.diff} />;
}
