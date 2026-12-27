import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import { ReviewPatchCache } from "@legioncode/client-ui";
import { samePollSnapshot } from "./samePollSnapshot";
import type { WorkspaceId } from "@repo/platform-protocol";
import type { DiffContent, GitStatusReady } from "@repo/shared-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DesktopReview, type DesktopReviewProps } from "./DesktopReview";
import { DesktopReviewPresentation, type DesktopReviewScopeControls } from "@legioncode/client-ui/review";

type GitReviewClient = Pick<AppServerClient, "getGitStatus" | "getGitDiff" | "listGitComparisonRefs">;
type WorkspaceRead = { git: GitStatusReady } | { error: string };
type FileRead = { path: string; sections: { label: string; diff: DiffContent }[]; error?: boolean };
const REVIEW_POLL_MS = 10_000;
const PATCH_REUSE_MS = 12_000;

/** Live Git observations and saved Turn review keep their own read owners. */
export function DesktopWorkspaceReview({ client, workspaceId, liveAvailable, saved, controls, scopeControls, comparisonRef, setComparisonRef }: {
  comparisonRef?: string;
  setComparisonRef: (ref?: string) => void;
  client: GitReviewClient;
  workspaceId: WorkspaceId;
  liveAvailable: boolean;
  saved: Omit<DesktopReviewProps, "controls" | "scopeControls">;
  controls: DesktopReviewProps["controls"];
  scopeControls: DesktopReviewScopeControls;
}) {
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
  const lastStatus = useRef<GitStatusReady | undefined>(undefined);
  const patches = useMemo(() => new ReviewPatchCache<{ read: FileRead; fetchedAt: number }>(),
    [client, workspaceId, comparisonRef]);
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
    patches.clear();
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const controller = new AbortController();
    let inFlight = false;
    const read = async () => {
      if (!active || inFlight || pendingPatchReads.current > 0 || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const status = await client.getGitStatus({ workspaceId, comparison, comparisonRef }, controller.signal);
        if (!status.gitAvailable) throw new Error("Workspace is not a Git repository.");
        if (!active) return;
        if (samePollSnapshot(lastStatus.current, status)) return;
        lastStatus.current = status;
        patches.clear();
        setResult({ git: status });
      } catch (error) {
        if (!active) return;
        const serverCode = error instanceof AppServerClientError ? error.serverCode : undefined;
        if (serverCode === "workspace_git_busy" && lastStatus.current !== undefined) return;
        lastStatus.current = undefined;
        patches.clear();
        const noBase = serverCode === "workspace_git_no_base";
        setResult({ error: noBase ? "No base branch found. Use Uncommitted to review this checkout."
          : "Workspace changes could not be loaded." });
      } finally {
        inFlight = false;
      }
    };
    const onRefresh = () => { void read(); };
    let interval: number | undefined;
    const syncVisibility = () => {
      window.clearInterval(interval);
      if (document.hidden) return;
      onRefresh();
      interval = window.setInterval(onRefresh, REVIEW_POLL_MS);
    };
    syncVisibility();
    window.addEventListener("focus", onRefresh);
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", onRefresh);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [client, workspaceId, revision, comparison, comparisonRef, visible, patches]);

  useEffect(() => {
    if (!visible || !path || !git) return;
    const cached = patches.get(path);
    const controller = new AbortController();
    let active = true;
    let reading = false;
    let timer: number | undefined;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      if (!active || document.hidden) return;
      timer = window.setTimeout(() => { void read(); }, delay);
    };
    const read = async () => {
      if (!active || reading || document.hidden) return;
      reading = true;
      pendingPatchReads.current += 1;
      try {
        const [unstaged, stagedDiff] = await Promise.all([
          client.getGitDiff({ workspaceId, path, comparison, comparisonRef, comparisonSnapshot: git.comparisonSnapshot, staged: false }, controller.signal),
          !comparison && staged ? client.getGitDiff({ workspaceId, path, staged: true }, controller.signal) : undefined,
        ]);
        if (!active) return;
        const sections = [{ label: "Unstaged changes", diff: unstaged }].filter(({ diff }) => hasPatch(diff));
        if (stagedDiff && hasPatch(stagedDiff)) sections.push({ label: "Staged changes", diff: stagedDiff });
        const previous = patches.get(path)?.read;
        const next = previous && sameSections(previous.sections, sections)
          ? previous : { path, sections };
        patches.set(path, { read: next, fetchedAt: performance.now() }, sections.map(({ diff }) => diff));
        setFileRead(next);
      } catch {
        if (active) setFileRead({ path, sections: [], error: true });
      } finally {
        reading = false;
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
    const syncVisibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void read();
    };
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [client, workspaceId, comparison, comparisonRef, visible, git, path, staged, revision, patches]);

  const error = result && "error" in result ? result.error : undefined;
  const currentFile = fileRead?.path === path ? fileRead : null;
  const loadedPatches = useMemo(() => {
    const loaded = new Map<string, FileRead>();
    for (const [filePath, { read }] of patches.entries()) loaded.set(filePath, read);
    if (currentFile) loaded.set(currentFile.path, currentFile);
    return loaded;
  }, [currentFile, fileRead, git, revision, patches]);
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

// Polls usually return the same patch. Compare it in place without making
// two more full-size copies of the file on the renderer thread.
function sameSections(left: FileRead["sections"], right: FileRead["sections"]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const { label, diff: a } = left[i]!;
    const { label: otherLabel, diff: b } = right[i]!;
    if (label !== otherLabel || a.oldPath !== b.oldPath || a.newPath !== b.newPath ||
        a.isBinary !== b.isBinary || a.isNewFile !== b.isNewFile || a.isDeleted !== b.isDeleted ||
        a.typeChange?.before.mode !== b.typeChange?.before.mode || a.typeChange?.after.mode !== b.typeChange?.after.mode ||
        a.typeChange?.before.binary !== b.typeChange?.before.binary || a.typeChange?.after.binary !== b.typeChange?.after.binary ||
        a.hunks.length !== b.hunks.length) return false;
    for (let j = 0; j < a.hunks.length; j++) {
      const x = a.hunks[j]!;
      const y = b.hunks[j]!;
      if (x.header !== y.header || x.oldStart !== y.oldStart || x.oldLines !== y.oldLines ||
          x.newStart !== y.newStart || x.newLines !== y.newLines || x.lines.length !== y.lines.length) return false;
      for (let k = 0; k < x.lines.length; k++) {
        const line = x.lines[k]!;
        const other = y.lines[k]!;
        if (line.content !== other.content || line.type !== other.type ||
            line.oldLineNumber !== other.oldLineNumber || line.newLineNumber !== other.newLineNumber) return false;
      }
    }
  }
  return true;
}
