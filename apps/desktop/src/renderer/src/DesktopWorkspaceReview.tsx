import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import type { WorkspaceId } from "@repo/platform-protocol";
import type { DiffContent, GitStatusReady } from "@repo/shared-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DesktopReview, type DesktopReviewProps } from "./DesktopReview";
import { DesktopReviewPresentation, type DesktopReviewScopeControls } from "./DesktopReviewPresentation";

type GitReviewClient = Pick<AppServerClient, "getGitStatus" | "getGitDiff" | "listGitComparisonRefs">;
type WorkspaceRead = { git: GitStatusReady } | { error: string };
type FileRead = { path: string; sections: { label: string; diff: DiffContent }[]; error?: boolean };
const REVIEW_POLL_MS = 10_000;
const PATCH_CACHE_LIMIT = 24;
const PATCH_REUSE_MS = 12_000;

/** Live Git observations and saved Turn review keep their own read owners. */
export function DesktopWorkspaceReview({ client, workspaceId, liveAvailable, saved, controls, scopeControls }: {
  client: GitReviewClient;
  workspaceId: WorkspaceId;
  liveAvailable: boolean;
  saved: Omit<DesktopReviewProps, "controls" | "scopeControls">;
  controls: DesktopReviewProps["controls"];
  scopeControls: DesktopReviewScopeControls;
}) {
  const [comparisonRef, setComparisonRef] = useState<string>();
  const source = scopeControls.value;
  if (source === "turn-diff" || source === "latest-turn")
    return <DesktopReview {...saved} controls={controls} scopeControls={scopeControls} />;
  if (!liveAvailable)
    return <DesktopReviewPresentation controls={controls} scopeControls={scopeControls} message="Live workspace changes are unavailable in this environment." />;
  return <LiveWorkspaceReview key={`${workspaceId}:${source}:${comparisonRef ?? ""}`}
    client={client} workspaceId={workspaceId} controls={controls} scopeControls={scopeControls}
    comparisonRef={source === "branch-changes" ? comparisonRef : undefined} onComparisonRef={setComparisonRef} />;
}

function LiveWorkspaceReview({ client, workspaceId, controls, scopeControls, comparisonRef, onComparisonRef }: {
  client: GitReviewClient;
  workspaceId: WorkspaceId;
  controls: DesktopReviewProps["controls"];
  scopeControls: DesktopReviewScopeControls;
  comparisonRef?: string;
  onComparisonRef: (ref?: string) => void;
}) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<WorkspaceRead | null>(null);
  const [fileRead, setFileRead] = useState<FileRead | null>(null);
  const statusFingerprint = useRef<string | undefined>(undefined);
  const patches = useRef(new Map<string, { read: FileRead; fetchedAt: number }>());
  const pendingPatchReads = useRef(0);
  const visible = controls.isReviewVisible !== false;
  const comparison = scopeControls.value === "branch-changes" ? "branch" : undefined;
  const git = result && "git" in result ? result.git : null;
  const files = useMemo(() => git?.files.map((file) =>
    git.lineCountsPartial && file.status === "untracked"
      ? { ...file, additions: null, deletions: null }
      : file), [git]);
  const selectedFile = files?.find((file) => file.path === selectedPath) ?? null;
  const path = selectedFile?.path;
  const staged = selectedFile?.isStaged;
  const refresh = () => {
    patches.current.clear();
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    if (!visible) return;
    let active = true;
    let inFlight = false;
    const read = async () => {
      if (!active || inFlight || pendingPatchReads.current > 0 || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const status = await client.getGitStatus({ workspaceId, comparison, comparisonRef });
        if (!status.gitAvailable) throw new Error("Workspace is not a Git repository.");
        if (!active) return;
        const fingerprint = JSON.stringify(status);
        if (statusFingerprint.current === fingerprint) return;
        statusFingerprint.current = fingerprint;
        patches.current.clear();
        setResult({ git: status });
      } catch (error) {
        if (!active) return;
        const serverCode = error instanceof AppServerClientError ? error.serverCode : undefined;
        if (serverCode === "workspace_git_busy" && statusFingerprint.current !== undefined) return;
        statusFingerprint.current = undefined;
        patches.current.clear();
        const noBase = serverCode === "workspace_git_no_base";
        setResult({ error: noBase ? "No base branch found. Use Uncommitted to review this checkout."
          : "Workspace changes could not be loaded." });
      } finally {
        inFlight = false;
      }
    };
    const onRefresh = () => { void read(); };
    onRefresh();
    window.addEventListener("focus", onRefresh);
    document.addEventListener("visibilitychange", onRefresh);
    const interval = window.setInterval(onRefresh, REVIEW_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
    };
  }, [client, workspaceId, revision, comparison, comparisonRef, visible]);

  useEffect(() => {
    if (!visible || !path || !git) return;
    const cached = patches.current.get(path);
    let active = true;
    let timer: number | undefined;
    const schedule = (delay: number) => {
      timer = window.setTimeout(() => { void read(); }, delay);
    };
    const read = async () => {
      if (document.visibilityState === "hidden") {
        schedule(PATCH_REUSE_MS);
        return;
      }
      pendingPatchReads.current += 1;
      try {
        const [unstaged, stagedDiff] = await Promise.all([
          client.getGitDiff({ workspaceId, path, comparison, comparisonRef, comparisonSnapshot: git.comparisonSnapshot, staged: false }),
          !comparison && staged ? client.getGitDiff({ workspaceId, path, staged: true }) : undefined,
        ]);
        if (!active) return;
        const sections = [{ label: "Unstaged changes", diff: unstaged }].filter(({ diff }) => hasPatch(diff));
        if (stagedDiff && hasPatch(stagedDiff)) sections.push({ label: "Staged changes", diff: stagedDiff });
        const previous = patches.current.get(path)?.read;
        const next = previous && JSON.stringify(previous.sections) === JSON.stringify(sections)
          ? previous : { path, sections };
        patches.current.delete(path);
        if (patches.current.size >= PATCH_CACHE_LIMIT) {
          const oldest = patches.current.keys().next();
          if (!oldest.done) patches.current.delete(oldest.value);
        }
        patches.current.set(path, { read: next, fetchedAt: performance.now() });
        setFileRead(next);
      } catch {
        if (active) setFileRead({ path, sections: [], error: true });
      } finally {
        pendingPatchReads.current -= 1;
        if (active) schedule(PATCH_REUSE_MS);
      }
    };
    // Revalidate only the open patch. File status can remain identical when an
    // edit changes patch contents without changing the line totals.
    const reuseFor = cached ? PATCH_REUSE_MS - (performance.now() - cached.fetchedAt) : 0;
    if (cached && reuseFor > 0) {
      setFileRead(cached.read);
      schedule(reuseFor);
    } else {
      void read();
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, workspaceId, comparison, comparisonRef, visible, git, path, staged, revision]);

  const error = result && "error" in result ? result.error : undefined;
  const currentFile = fileRead?.path === path ? fileRead : null;
  const loadedPatches = useMemo(() => {
    const loaded = new Map<string, FileRead>();
    for (const [filePath, { read }] of patches.current) loaded.set(filePath, read);
    if (currentFile) loaded.set(currentFile.path, currentFile);
    return loaded;
  }, [currentFile, fileRead, git, revision]);
  const getSearchPatches = useCallback((paths: readonly string[]) => paths.flatMap((filePath) => {
    const sections = loadedPatches.get(filePath)?.sections ?? [];
    if (comparison) return sections[0] ? [{ path: filePath, diff: sections[0].diff }] : [];
    return sections.map(({ label, diff: patch }) => ({ path: filePath, section: label, diff: patch }));
  }), [loadedPatches, comparison]);
  return <DesktopReviewPresentation controls={controls} scopeControls={scopeControls} fullContext
    files={files} selectedFile={selectedFile} onSelectFile={(file) => setSelectedPath(file?.path ?? null)}
    getSearchPatches={getSearchPatches}
    diff={comparison ? currentFile?.sections[0]?.diff : undefined}
    diffSections={!comparison && currentFile?.sections.length ? currentFile.sections : undefined}
    comparison={comparison ? {
      branch: git?.branch,
      base: git?.comparisonBase,
      selectedRef: comparisonRef,
      onSelect: onComparisonRef,
      loadRefs: () => client.listGitComparisonRefs({ workspaceId }),
    } : undefined}
    checkoutBranch={comparison ? undefined : git?.branch}
    onRefresh={refresh}
    truncated={git?.comparisonTruncated}
    notice={git?.comparisonTruncated ? `Showing the first ${git.files.length.toLocaleString()} changed files.` : undefined}
    message={!result ? "Loading workspace changes…" : error} error={Boolean(error)}
    onRetry={error || currentFile?.error ? refresh : undefined}
    emptyLabel={comparison ? "No changes against the base branch." : "No uncommitted changes."}
    missingDiffLabel={currentFile?.error ? "This file’s patch could not be loaded."
      : !currentFile ? "Loading file diff…" : "No patch content is available for this file."} />;
}

function hasPatch(diff: DiffContent): boolean {
  return diff.hunks.length > 0 || diff.isBinary || diff.isNewFile || diff.isDeleted;
}
