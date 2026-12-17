import { useEffect, useMemo, useState } from "react";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import type { ChangedFileDiffState } from "./changed-files-types.js";
import { calculateDiffStats } from "./diff-statistics.js";

type DiffStates = Record<string, ChangedFileDiffState>;

export function useChangedFileDiffStates(
  files: FileStatus[],
  loadFileDiff: ((file: FileStatus) => Promise<DiffContent>) | undefined,
  mode: "counts" | "full" = "full",
): DiffStates {
  // A path can occur in multiple turns. Keep results bound to their exact
  // source and initialize the loading rows in a single pass.
  const initial = useMemo<DiffStates>(() => Object.fromEntries(
    files.map((file) => [file.path, { loading: Boolean(loadFileDiff) }]),
  ), [files, loadFileDiff]);
  const [result, setResult] = useState<{ initial: DiffStates; states: DiffStates } | null>(null);

  useEffect(() => {
    if (!loadFileDiff || !files.length) return;
    let cancelled = false;
    const load = async (file: FileStatus): Promise<ChangedFileDiffState> => {
      try {
        const diff = await loadFileDiff(file);
        return mode === "counts"
          ? { loading: false, stats: calculateDiffStats(diff) }
          : { loading: false, diff };
      } catch (error) {
        return { loading: false, error: error instanceof Error ? error.message : String(error) };
      }
    };
    // Avoid materializing an entire change set at once to calculate totals.
    void (async () => {
      for (let start = 0; start < files.length && !cancelled; start += 3) {
        const batch = files.slice(start, start + 3);
        const results = await Promise.all(batch.map(load));
        if (cancelled) return;
        const updates = Object.fromEntries(batch.map((file, i) => [file.path, results[i]!]));
        setResult((current) => ({
          initial,
          states: { ...(current?.initial === initial ? current.states : initial), ...updates },
        }));
      }
    })();
    return () => { cancelled = true; };
  }, [initial, files, loadFileDiff, mode]);

  return result?.initial === initial ? result.states : initial;
}
