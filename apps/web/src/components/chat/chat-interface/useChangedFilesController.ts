/* eslint-disable react-hooks/immutability -- These refs are intentional mutable caches shared by the extracted controller hooks. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Message } from "@ai-sdk/react";
import type {
  DiffContent,
  EditArtifactIdentity,
  FileStatus,
  PromptArtifactReviewSource,
} from "@repo/shared-types";
import { EditArtifactIdentitySchema } from "@repo/shared-types";
import { isTerminalRunStatus } from "../../../lib/run-status.js";
import {
  getEditArtifactDiff,
  getEditArtifactReviewSourceByMessageWithStatus,
} from "../../../services/api/artifactReads.js";
import {
  areFileStatusListsEqual,
  buildArtifactChangedFileDiffCacheKey,
  ReviewPatchCache,
} from "@legioncode/client-ui";
import {
  logClientEvent,
  logClientWarning,
} from "../../../lib/client-logger.js";
import type { TurnDiffPayload } from "@legioncode/sdk";
import { buildDiffContentFromTurnDiff, readConversationHistoryItems } from "@legioncode/sdk";

interface ChangedFilesControllerInput {
  messages: Message[];
  runId: string;
  isLoading: boolean;
  summaryStatus?: string | null;
  turnDiff: TurnDiffPayload | null;
  artifactIdentity?: EditArtifactIdentity | null;
}

type ArtifactLookupInput = Pick<
  ChangedFilesControllerInput,
  "isLoading" | "messages" | "runId" | "summaryStatus" | "artifactIdentity"
>;

const MAX_ARTIFACT_LOOKUP_ATTEMPTS = 3;
const ARTIFACT_LOOKUP_RETRY_DELAY_MS = 500;

interface ArtifactLookupRequest {
  messageId: string;
  identity: EditArtifactIdentity;
}

export function useChangedFilesController(input: ChangedFilesControllerInput) {
  const [snapshots, setSnapshots] = useState<Record<string, FileStatus[]>>({});
  const [artifacts, setArtifacts] = useState<
    Record<string, PromptArtifactReviewSource>
  >({});
  const [artifactRetryVersion, setArtifactRetryVersion] = useState(0);
  const refs = useChangedFilesRefs();
  const latestAssistantMessageId = useMemo(
    () => findLatestAssistantMessageId(input.messages),
    [input.messages],
  );
  const loadChangedFileDiff = useChangedFileDiffLoader(
    artifacts,
    refs.diffCache,
    input.turnDiff,
    latestAssistantMessageId,
  );
  const loadArtifactChangedFileDiff = useArtifactDiffLoader(
    refs.diffCache,
    input.artifactIdentity,
  );
  const artifactLookupInput = useMemo<ArtifactLookupInput>(
    () => ({
      isLoading: input.isLoading,
      messages: input.messages,
      runId: input.runId,
      summaryStatus: input.summaryStatus,
      artifactIdentity: input.artifactIdentity,
    }),
    [
      input.artifactIdentity,
      input.isLoading,
      input.messages,
      input.runId,
      input.summaryStatus,
    ],
  );

  useEffect(
    () => () => {
      if (refs.artifactRetryTimer.current) {
        clearTimeout(refs.artifactRetryTimer.current);
      }
    },
    [refs],
  );

  useResetChangedFiles(input.runId, refs, setSnapshots, setArtifacts);
  useArtifactSources(
    artifactLookupInput,
    artifactRetryVersion,
    refs,
    setArtifacts,
    setArtifactRetryVersion,
  );
  useChangedFileSnapshots(input, latestAssistantMessageId, setSnapshots);

  return {
    snapshots,
    artifacts,
    loadChangedFileDiff,
    loadArtifactChangedFileDiff,
  };
}

function createDiffCache() {
  return {
    files: new ReviewPatchCache<DiffContent>(),
    pending: new Map<string, Promise<DiffContent>>(),
    controller: new AbortController(),
  };
}

function useChangedFilesRefs() {
  const diffCache = useRef<ReturnType<typeof createDiffCache> | null>(null);
  const artifactAttempts = useRef<Map<string, number>>(new Map());
  const settledArtifactMessageIds = useRef<Set<string>>(new Set());
  const artifactRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return useMemo(
    () => ({
      diffCache,
      artifactAttempts,
      settledArtifactMessageIds,
      artifactRetryTimer,
    }),
    [],
  );
}

type ChangedFilesRefs = ReturnType<typeof useChangedFilesRefs>;

function useChangedFileDiffLoader(
  artifacts: Record<string, PromptArtifactReviewSource>,
  diffCache: ChangedFilesRefs["diffCache"],
  turnDiff: TurnDiffPayload | null,
  turnDiffMessageId: string | null,
) {
  return useCallback(
    async (messageId: string, file: FileStatus): Promise<DiffContent> => {
      const source = artifacts[messageId];
      if (source) {
        logClientEvent("artifact/diff", "source-selected", {
          source: "saved-artifact",
          messageId,
          artifactId: source.artifactId,
          path: file.path,
        });
        return loadCachedArtifactDiff(
          source.artifactId,
          file,
          diffCache,
          source,
        );
      }

      if (turnDiff && messageId === turnDiffMessageId) {
        const diff = buildDiffContentFromTurnDiff(turnDiff, file.path);
        if (diff) {
          logClientEvent("artifact/diff", "source-selected", {
            source: "canonical-turn-diff",
            messageId,
            path: file.path,
          });
          return diff;
        }
      }

      throw new Error(`Turn-owned diff for ${file.path} is unavailable.`);
    },
    [artifacts, diffCache, turnDiff, turnDiffMessageId],
  );
}

function useArtifactDiffLoader(
  diffCache: ChangedFilesRefs["diffCache"],
  identity: EditArtifactIdentity | null | undefined,
) {
  return useCallback(
    (artifactId: string, file: FileStatus) => {
      if (!identity) {
        return Promise.reject(
          new Error(`Turn identity is required to load ${file.path}.`),
        );
      }
      return loadCachedArtifactDiff(artifactId, file, diffCache, identity);
    },
    [diffCache, identity],
  );
}

async function loadCachedArtifactDiff(
  artifactId: string,
  file: FileStatus,
  diffCache: ChangedFilesRefs["diffCache"],
  identity: EditArtifactIdentity,
): Promise<DiffContent> {
  const cacheKey = JSON.stringify([identity.workspaceId, identity.threadId, identity.turnId,
    identity.runAttemptId, buildArtifactChangedFileDiffCacheKey(artifactId, file)]);
  const cache = diffCache.current;
  if (!cache) throw new DOMException("Review closed", "AbortError");
  const cached = cache.files.get(cacheKey);
  if (cached) {
    logClientEvent("artifact/diff", "cache-hit", {
      artifactId,
      path: file.path,
    });
    return cached;
  }
  const pending = cache.pending.get(cacheKey);
  if (pending) return pending;
  logClientEvent("artifact/diff", "fetching", {
    artifactId,
    path: file.path,
  });
  const reading = getEditArtifactDiff({
    artifactId,
    path: file.path,
    identity,
  }, cache.controller.signal).then(({ diff }) => {
    cache.controller.signal.throwIfAborted();
    cache.files.set(cacheKey, diff, [diff]);
    logClientEvent("artifact/diff", "loaded", {
      artifactId,
      path: file.path,
      hunkCount: diff.hunks.length,
    });
    return diff;
  }).finally(() => { cache.pending.delete(cacheKey); });
  cache.pending.set(cacheKey, reading);
  return reading;
}

function useResetChangedFiles(
  runId: string,
  refs: ChangedFilesRefs,
  setSnapshots: React.Dispatch<
    React.SetStateAction<Record<string, FileStatus[]>>
  >,
  setArtifacts: React.Dispatch<
    React.SetStateAction<Record<string, PromptArtifactReviewSource>>
  >,
) {
  useEffect(() => {
    const cache = createDiffCache();
    refs.diffCache.current = cache;
    refs.artifactAttempts.current = new Map();
    refs.settledArtifactMessageIds.current = new Set();
    if (refs.artifactRetryTimer.current) {
      clearTimeout(refs.artifactRetryTimer.current);
      refs.artifactRetryTimer.current = null;
    }
    setSnapshots({});
    setArtifacts({});
    logClientEvent("artifact/state", "scope-reset", { runId });
    return () => {
      refs.diffCache.current = null;
      cache.controller.abort();
      cache.files.clear();
    };
  }, [refs, runId, setArtifacts, setSnapshots]);
}

function useArtifactSources(
  input: ArtifactLookupInput,
  artifactRetryVersion: number,
  refs: ChangedFilesRefs,
  setArtifacts: React.Dispatch<
    React.SetStateAction<Record<string, PromptArtifactReviewSource>>
  >,
  setArtifactRetryVersion: React.Dispatch<React.SetStateAction<number>>,
) {
  useEffect(() => {
    if (!input.runId) return;
    const requests = selectArtifactLookupIds(input, refs);
    if (!requests.length) return;
    const controller = new AbortController();
    const started = performance.now();
    // Do not depend on artifact state here. Publishing a fast reply should
    // never cancel another message's in-flight read or consume a retry.
    void readConversationHistoryItems(requests, {
      concurrency: 2,
      signal: controller.signal,
      read: (request, signal) => getEditArtifactReviewSourceByMessageWithStatus({
        runId: input.runId,
        assistantMessageId: request.messageId,
        identity: request.identity,
      }, signal),
      publish: ({ messageId }, result) => {
        const attempts = (refs.artifactAttempts.current.get(messageId) ?? 0) + 1;
        refs.artifactAttempts.current.set(messageId, attempts);
        if (result.status === "fulfilled") {
          const { source, status } = result.value;
          if (source || (status === 204 && canRetryArtifactLookup(input, messageId))) {
            refs.settledArtifactMessageIds.current.add(messageId);
            if (source) {
              logClientEvent("artifact/hydration", "message-resolved", {
                fileCount: source.files.length, elapsedMs: Math.round(performance.now() - started),
              });
              setArtifacts(current => ({ ...current, [messageId]: source }));
            }
            return;
          }
        } else {
          logClientWarning("artifact/hydration", "message-failed", { attempts });
        }
        if (canRetryArtifactLookup(input, messageId) && attempts < MAX_ARTIFACT_LOOKUP_ATTEMPTS &&
            !refs.artifactRetryTimer.current) {
          refs.artifactRetryTimer.current = setTimeout(() => {
            refs.artifactRetryTimer.current = null;
            setArtifactRetryVersion(version => version + 1);
          }, ARTIFACT_LOOKUP_RETRY_DELAY_MS);
        }
      },
    });
    return () => controller.abort();
  }, [artifactRetryVersion, input, refs, setArtifactRetryVersion, setArtifacts]);
}

function selectArtifactLookupIds(input: ArtifactLookupInput, refs: ChangedFilesRefs): ArtifactLookupRequest[] {
  const latest = findLatestAssistantMessageId(input.messages);
  const requests: ArtifactLookupRequest[] = [];
  const seen = new Set<string>();
  for (let index = input.messages.length - 1; index >= 0; index--) {
    const message = input.messages[index];
    if (!message || message.role !== "assistant" || seen.has(message.id) ||
        refs.settledArtifactMessageIds.current.has(message.id)) continue;
    const attempts = refs.artifactAttempts.current.get(message.id) ?? 0;
    if (attempts >= MAX_ARTIFACT_LOOKUP_ATTEMPTS ||
        (attempts > 0 && (message.id !== latest || !canRetryArtifactLookup(input, message.id)))) continue;
    const identity = resolveMessageArtifactIdentity(message, message.id === latest ? input.artifactIdentity : null);
    if (!identity) continue;
    seen.add(message.id);
    requests.push({ messageId: message.id, identity });
  }
  return requests;
}

function canRetryArtifactLookup(input: ArtifactLookupInput, messageId: string) {
  return !input.isLoading && isTerminalRunStatus(input.summaryStatus) &&
    messageId === findLatestAssistantMessageId(input.messages);
}

function resolveMessageArtifactIdentity(
  message: Message,
  activeIdentity: EditArtifactIdentity | null | undefined,
): EditArtifactIdentity | null {
  const data = (message as Message & { data?: unknown }).data;
  if (data && typeof data === "object" && "metadata" in data) {
    const metadata = (data as { metadata?: unknown }).metadata;
    if (
      metadata &&
      typeof metadata === "object" &&
      "artifactScope" in metadata
    ) {
      const parsed = EditArtifactIdentitySchema.safeParse(
        (metadata as { artifactScope?: unknown }).artifactScope,
      );
      if (parsed.success) return parsed.data;
    }
  }
  return activeIdentity ?? null;
}

function useChangedFileSnapshots(
  input: ChangedFilesControllerInput,
  latestAssistantMessageId: string | null,
  setSnapshots: React.Dispatch<
    React.SetStateAction<Record<string, FileStatus[]>>
  >,
) {
  useEffect(() => {
    if (!input.isLoading && input.turnDiff && latestAssistantMessageId) {
      const files = input.turnDiff.files.map(mapTurnDiffFileToStatus);
      if (files.length === 0) return;
      logClientEvent("artifact/snapshot", "assigned", {
        runId: input.runId,
        assistantMessageId: latestAssistantMessageId,
        fileCount: files.length,
        source: "canonical-turn-diff",
      });
      setSnapshots((current) => {
        return areFileStatusListsEqual(current[latestAssistantMessageId], files)
          ? current
          : { ...current, [latestAssistantMessageId]: files };
      });
      return;
    }
  }, [
    input.isLoading,
    input.runId,
    input.turnDiff,
    latestAssistantMessageId,
    setSnapshots,
  ]);
}

function mapTurnDiffFileToStatus(
  file: TurnDiffPayload["files"][number],
): FileStatus {
  return {
    path: file.path,
    status: (file.status ?? "modified") as FileStatus["status"],
    additions: file.additions ?? 0,
    deletions: file.deletions ?? 0,
    isStaged: false,
  };
}

function findLatestAssistantMessageId(messages: Message[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant")
      return messages[index]?.id ?? null;
  }
  return null;
}
