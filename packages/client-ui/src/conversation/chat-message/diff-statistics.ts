import type { DiffContent, FileStatus } from "@repo/shared-types";
import type { ChangeLineStats, ChangedFileDiffState } from "./changed-files-types.js";

export function calculateChangedFileTotals(
  files: FileStatus[],
  diffStates: Record<string, ChangedFileDiffState>,
): ChangeLineStats {
  return files.reduce<ChangeLineStats>(
    (totals, file) => {
      const stats = getFileStats(file, diffStates[file.path]);
      if (stats.additions === null || stats.deletions === null)
        return { additions: null, deletions: null };
      if (totals.additions === null || totals.deletions === null) return totals;
      return {
        additions: totals.additions + stats.additions,
        deletions: totals.deletions + stats.deletions,
      };
    },
    { additions: 0, deletions: 0 },
  );
}

export function getFileStats(
  file: FileStatus,
  diffState?: ChangedFileDiffState,
): ChangeLineStats {
  if (file.additions > 0 || file.deletions > 0)
    return { additions: file.additions, deletions: file.deletions };
  if (diffState?.stats) return diffState.stats;
  if (diffState?.diff) return calculateDiffStats(diffState.diff);
  if (diffState?.loading && file.additions === 0 && file.deletions === 0)
    return { additions: null, deletions: null };
  return { additions: file.additions, deletions: file.deletions };
}

export function calculateDiffStats(diff: DiffContent): ChangeLineStats {
  let additions = 0;
  let deletions = 0;
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.type === "added") additions++;
      else if (line.type === "deleted") deletions++;
    }
  }
  return { additions, deletions };
}

export function splitPathForDisplay(path: string): {
  directory: string;
  name: string;
} {
  const lastSlashIndex = path.lastIndexOf("/");
  return lastSlashIndex < 0
    ? { directory: "", name: path }
    : {
        directory: path.slice(0, lastSlashIndex + 1),
        name: path.slice(lastSlashIndex + 1),
      };
}
