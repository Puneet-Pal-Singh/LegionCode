import { useEffect, useMemo, useState } from "react";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import type { ChangedFileDiffState } from "./changed-files-types.js";

type DiffStates = Record<string, ChangedFileDiffState>;

export function useChangedFileDiffStates(
  files: FileStatus[],
  loadFileDiff: ((file: FileStatus) => Promise<DiffContent>) | undefined,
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
    const update = (path: string, value: ChangedFileDiffState) => {
      if (cancelled) return;
      setResult((current) => ({
        initial,
        states: { ...(current?.initial === initial ? current.states : initial), [path]: value },
      }));
    };
    for (const file of files) {
      void loadFileDiff(file).then(
        (diff) => update(file.path, { loading: false, diff }),
        (error: unknown) => update(file.path, {
          loading: false, error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    return () => { cancelled = true; };
  }, [initial, files, loadFileDiff]);

  return result?.initial === initial ? result.states : initial;
}
