import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildDiffContentFromTurnDiff, TurnIdSchema, type PlatformClient } from "@legioncode/sdk";
import type { DiffContent, FileStatus } from "@repo/shared-types";
import { createWebPlatformClient } from "../../services/api/platformClient";
import type { CanonicalTurnReviewSource } from "../../services/review/ReviewSourceResolver";

type SavedTurnDiff = NonNullable<Awaited<ReturnType<PlatformClient["getTurnDiff"]>>>;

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
  const client = useMemo(() => hostedKey ? createWebPlatformClient() : null, [hostedKey]);
  const active = useRef<{
    selection: typeof selection;
    controller: AbortController;
    savedDiff?: Promise<SavedTurnDiff>;
    fileRequest?: symbol;
  } | null>(null);
  const [result, setResult] = useState<{
    selection: typeof selection;
    path: string;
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
      if (hostedKey === undefined) {
        diff = await source.loadFileDiff(file);
      } else {
        if (!client) throw new Error("Saved review requires an active workspace and account.");
        const savedDiff = owner.savedDiff ??= client.getTurnDiff(
          { turnId: TurnIdSchema.parse(turnId) },
          { signal: owner.controller.signal },
        ).then((saved) => {
          if (!saved || saved.turnId !== turnId) throw new Error("Saved changes are unavailable for this turn.");
          return saved;
        });
        try {
          const savedFile = buildDiffContentFromTurnDiff(await savedDiff, path);
          if (!savedFile) throw new Error("Saved changes are unavailable for this file.");
          diff = savedFile;
        } catch (error) {
          if (owner.savedDiff === savedDiff) owner.savedDiff = undefined;
          throw error;
        }
      }
      if (isCurrent()) setResult({ selection, path, diff, loading: false, error: null });
    } catch {
      if (isCurrent()) setResult({
        selection, path, diff: null, loading: false, error: "Saved changes are unavailable. Select the file to try again.",
      });
    }
  }, [client, enabled, files, hostedKey, selection, source, turnId]);

  return { fetchTurnDiff, result: result?.selection === selection ? result : null };
}
