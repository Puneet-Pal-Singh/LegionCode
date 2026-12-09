import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
import type { WorkspaceId } from "@repo/platform-protocol";
import type { DiffContent, GitStatusReady } from "@repo/shared-types";
import { useEffect, useState } from "react";
import { DesktopReview, type DesktopReviewProps } from "./DesktopReview";
import { DesktopReviewPresentation, type DesktopReviewScopeControls } from "./DesktopReviewPresentation";

type GitReviewClient = Pick<AppServerClient, "getGitStatus" | "getGitDiff">;
type WorkspaceRead = { git: GitStatusReady } | { error: string };
type FileRead = { path: string; sections: { label: string; diff: DiffContent }[]; error?: boolean };

/** Live Git observations and saved Turn review keep their own read owners. */
export function DesktopWorkspaceReview({ client, workspaceId, liveAvailable, saved, controls, scopeControls }: {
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
  return <LiveWorkspaceReview key={source} client={client} workspaceId={workspaceId} controls={controls} scopeControls={scopeControls} />;
}

function LiveWorkspaceReview({ client, workspaceId, controls, scopeControls }: {
  client: GitReviewClient;
  workspaceId: WorkspaceId;
  controls: DesktopReviewProps["controls"];
  scopeControls: DesktopReviewScopeControls;
}) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<WorkspaceRead | null>(null);
  const [fileRead, setFileRead] = useState<FileRead | null>(null);
  const visible = controls.isReviewVisible !== false;
  const comparison = scopeControls.value === "branch-changes" ? "branch" : undefined;
  const git = result && "git" in result ? result.git : null;
  const selectedFile = git?.files.find((file) => file.path === selectedPath) ?? git?.files[0] ?? null;
  const path = selectedFile?.path;
  const staged = selectedFile?.isStaged;
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    let inFlight = false;
    const read = async () => {
      if (!active || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const status = await client.getGitStatus({ workspaceId, comparison });
        if (!status.gitAvailable) throw new Error("Workspace is not a Git repository.");
        if (active) setResult({ git: status });
      } catch (error) {
        if (!active) return;
        const noBase = error instanceof AppServerClientError && error.serverCode === "workspace_git_no_base";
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
    const interval = window.setInterval(onRefresh, 5_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
    };
  }, [client, workspaceId, revision, comparison, visible]);

  useEffect(() => {
    if (!visible || !path || !git) return;
    let active = true;
    const read = async () => {
      try {
        const unstaged = await client.getGitDiff({ workspaceId, path, comparison, staged: false });
        if (!active) return;
        const sections = [{ label: "Unstaged changes", diff: unstaged }].filter(({ diff }) => hasPatch(diff));
        if (!comparison && staged) {
          const stagedDiff = await client.getGitDiff({ workspaceId, path, staged: true });
          if (hasPatch(stagedDiff)) sections.push({ label: "Staged changes", diff: stagedDiff });
        }
        if (active) setFileRead({ path, sections });
      } catch {
        if (active) setFileRead({ path, sections: [], error: true });
      }
    };
    void read();
    return () => { active = false; };
  }, [client, workspaceId, comparison, visible, git, path, staged]);

  const error = result && "error" in result ? result.error : undefined;
  const currentFile = fileRead?.path === path ? fileRead : null;
  return <DesktopReviewPresentation controls={controls} scopeControls={scopeControls}
    files={git?.files} selectedFile={selectedFile} onSelectFile={(file) => setSelectedPath(file.path)}
    diff={comparison ? currentFile?.sections[0]?.diff : undefined}
    diffSections={!comparison && currentFile?.sections.length ? currentFile.sections : undefined}
    comparisonBase={git?.comparisonBase} onRefresh={refresh}
    notice={git?.comparisonTruncated ? `Showing the first ${git.files.length.toLocaleString()} changed files.` : undefined}
    message={!result ? "Loading workspace changes…" : error} error={Boolean(error)}
    onRetry={error ? refresh : undefined}
    emptyLabel={comparison ? "No changes against the base branch." : "No uncommitted changes."}
    missingDiffLabel={currentFile?.error ? "This file’s patch could not be loaded."
      : !currentFile ? "Loading file diff…" : "No patch content is available for this file."} />;
}

function hasPatch(diff: DiffContent): boolean {
  return diff.hunks.length > 0 || diff.isBinary || diff.isNewFile || diff.isDeleted;
}
