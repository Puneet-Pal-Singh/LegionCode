import { useCallback, useMemo, useState } from "react";
import { readPatchDiffs, type DiffContent } from "@repo/shared-types";
import type { CloudInspectionResult } from "@repo/platform-protocol";
import { DesktopReviewPresentation, type DesktopReviewFile } from "../review/DesktopReviewPresentation.js";

type Changes = Extract<CloudInspectionResult, { kind: "changes" }>;
type Base = "start" | "head";

function reviewFiles(result?: Changes) {
  const files: DesktopReviewFile[] = [];
  const patches = new Map<string, DiffContent>();
  for (const diff of readPatchDiffs(result?.patch ?? "")) {
    const path = diff.isDeleted ? diff.oldPath : diff.newPath;
    let additions = 0;
    let deletions = 0;
    // A bounded response can end mid-hunk. Never pass incomplete line ranges
    // to the virtualized renderer or display their counts as final.
    const hunks = diff.hunks.filter(hunk => {
      let added = 0;
      let removed = 0;
      for (const line of hunk.lines) {
        if (line.type === "added") added++;
        if (line.type === "deleted") removed++;
        // The patch reader retains the Git marker. Pierre adds it during rendering.
        line.content = line.content.slice(1);
      }
      if (hunk.lines.length - added !== hunk.oldLines || hunk.lines.length - removed !== hunk.newLines) return false;
      additions += added;
      deletions += removed;
      return true;
    });
    const available = hunks.length === diff.hunks.length && !diff.isBinary;
    files.push({ path, isStaged: false, status: diff.isDeleted ? "deleted" : diff.isNewFile ? "added" : "modified",
      additions: available ? additions : null, deletions: available ? deletions : null });
    patches.set(path, { ...diff, hunks });
  }
  return { files, patches };
}

export default function CloudChangesReview({ name, result, saved, error, base, changeBase, refresh }: {
  name: string;
  result?: Changes;
  saved: boolean;
  error: string;
  base: Base;
  changeBase: (base: Base) => void;
  refresh: () => void;
}) {
  const [tree, setTree] = useState(false);
  const [path, select] = useState<string | null>();
  const { files, patches } = useMemo(() => reviewFiles(result), [result]);
  const selected = path === null ? null : files.find(file => file.path === path) ?? files[0] ?? null;
  const search = useCallback((paths: readonly string[]) => paths.flatMap(path => {
    const diff = patches.get(path);
    return diff ? [{ path, diff }] : [];
  }), [patches]);
  const message = error || (!result ? "Checking changes…" : result.patch && !files.length
    ? "This patch could not be displayed." : undefined);
  return <div className="min-h-0 flex-1">
    <DesktopReviewPresentation
      controls={{ isChangesOpen: tree, onToggleChanges: () => setTree(value => !value), isReviewVisible: true }}
      scopeControls={saved ? {
        value: "branch-changes",
        availableScopes: ["branch-changes"],
        labels: { "branch-changes": "Saved draft" },
        onChange: () => {},
      } : {
        value: base === "head" ? "git-changes" : "branch-changes",
        availableScopes: ["branch-changes", "git-changes"],
        labels: { "branch-changes": "Since checkout" },
        onChange: scope => changeBase(scope === "git-changes" ? "head" : "start"),
      }}
      checkoutBranch={result?.branch}
      notice={result?.truncated ? name + " · Partial diff. Totals unavailable." : name}
      repositoryTotals={result && !result.truncated ? { additions: result.additions, deletions: result.deletions } : null}
      files={files} selectedFile={selected} onSelectFile={file => select(file?.path ?? null)}
      diff={selected ? patches.get(selected.path) : null}
      getSearchPatches={search}
      onRefresh={saved ? undefined : refresh}
      truncated={result?.truncated}
      message={message} error={Boolean(error)} onRetry={error ? refresh : undefined}
      emptyLabel={result?.truncated ? "Diff incomplete" : "No file changes yet"}
    />
  </div>;
}
