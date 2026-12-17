import { useCallback, useEffect, useRef, useState } from "react";
import { ReviewPatchCache } from "@legioncode/client-ui";
import type { DiffContent, EditArtifactIdentity } from "@repo/shared-types";
import { getEditArtifactDiff } from "../services/api/artifactReads.js";

export interface UseEditArtifactDiffResult {
  diff: DiffContent | null;
  loading: boolean;
  error: string | null;
  fetch: (path: string) => Promise<void>;
}

export function useEditArtifactDiff(
  artifactId: string | undefined,
  identity: EditArtifactIdentity | null,
): UseEditArtifactDiffResult {
  const [diff, setDiff] = useState<DiffContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cache] = useState(() => new ReviewPatchCache<DiffContent>());
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    setDiff(null);
    setLoading(false);
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
      cache.clear();
    };
  }, [artifactId, identity, cache]);

  const fetchDiff = useCallback(
    async (path: string): Promise<void> => {
      // Even a cache hit supersedes a slower read for the previous file.
      pending.current?.abort();
      pending.current = null;
      if (!artifactId || !identity) {
        setDiff(null);
        setLoading(false);
        setError("No edit artifact selected");
        return;
      }

      const cacheKey = JSON.stringify([identity.workspaceId, identity.threadId, identity.turnId,
        identity.runAttemptId, artifactId, path]);
      const cachedDiff = cache.get(cacheKey);
      if (cachedDiff) {
        setDiff(cachedDiff);
        setLoading(false);
        setError(null);
        return;
      }

      const controller = new AbortController();
      pending.current = controller;
      setDiff(null);
      setLoading(true);
      setError(null);

      try {
        const response = await getEditArtifactDiff({
          artifactId,
          path,
          identity,
        }, controller.signal);
        if (controller.signal.aborted) {
          return;
        }
        cache.set(cacheKey, response.diff, [response.diff]);
        setDiff(response.diff);
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        const message = err instanceof Error ? err.message : "Unknown error";
        setError(message);
        setDiff(null);
      } finally {
        if (pending.current === controller) {
          pending.current = null;
          setLoading(false);
        }
      }
    },
    [artifactId, identity, cache],
  );

  return { diff, loading, error, fetch: fetchDiff };
}
