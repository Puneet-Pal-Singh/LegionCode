import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import { readHostedSavedTurnFileDiff } from "../../services/api/artifactReads";
import type { CanonicalTurnReviewSource } from "../../services/review/ReviewSourceResolver";

export function useReviewTurnDiff({
  targetKey,
  turnId,
  hostedKey,
  enabled,
  source,
  files,
}: {
  targetKey: string;
  turnId: string | null;
  hostedKey: string | null | undefined;
  enabled: boolean;
  source: CanonicalTurnReviewSource | null;
  files: FileStatus[];
}) {
  const selection = useMemo(() => ({ targetKey, turnId, enabled }), [targetKey, turnId, enabled]);
  const active = useRef<{
    selection: typeof selection;
    controller: AbortController;
    savedDiff?: ReturnType<typeof readHostedSavedTurnFileDiff>;
    fileRequest?: symbol;
  } | null>(null);
  const [result, setResult] = useState<{
    selection: typeof selection;
    path: string;
    readTurnFile?: (path: string) => DiffContent | null;
    diff: DiffContent | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  useLayoutEffect(() => {
    const owner = { selection, controller: new AbortController() };
    active.current = owner;
    return () => {
      active.current = null;
      owner.controller.abort();
    };
  }, [selection]);

  const fetchTurnDiff = useCallback(async (path: string): Promise<void> => {
    const owner = active.current;
    const file = files.find((candidate) => candidate.path === path);
    if (!owner || owner.selection !== selection || !enabled || !source || source.turnId !== turnId || !file) return;

    const fileRequest = Symbol();
    owner.fileRequest = fileRequest;
    const isCurrent = () => active.current === owner && owner.fileRequest === fileRequest;
    setResult({ selection, path, diff: null, loading: true, error: null });

    try {
      let diff: DiffContent;
      let readTurnFile: ((path: string) => DiffContent | null) | undefined;
      if (hostedKey === undefined) {
        diff = await source.loadFileDiff(file);
      } else {
        if (!hostedKey || !turnId) throw new Error("Saved review requires an active workspace and account.");
        const savedDiff = owner.savedDiff ??= readHostedSavedTurnFileDiff(turnId, owner.controller.signal);
        try {
          readTurnFile = await savedDiff;
          const savedFile = readTurnFile(path);
          if (!savedFile) throw new Error("Saved changes are unavailable for this file.");
          diff = savedFile;
        } catch (error) {
          if (owner.savedDiff === savedDiff) owner.savedDiff = undefined;
          throw error;
        }
      }
      if (isCurrent()) setResult({ selection, path, diff, readTurnFile, loading: false, error: null });
    } catch {
      if (isCurrent()) setResult({
        selection, path, diff: null, loading: false, error: "Saved changes are unavailable. Select the file to try again.",
      });
    }
  }, [enabled, files, hostedKey, selection, source, turnId]);

  return { fetchTurnDiff, result: result?.selection === selection ? result : null };
}
