import type { EditArtifactReviewFile, FileStatus, GitStatusResponse } from "@repo/shared-types";

export function mapArtifactFilesToStatus(
  files: EditArtifactReviewFile[],
): FileStatus[] {
  return files.map((file) => ({
    path: file.path,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    isStaged: file.isStaged ?? false,
  }));
}

export function collectStagedFilePaths(files: FileStatus[]): Set<string> {
  return new Set(
    files.filter((file) => file.isStaged).map((file) => file.path),
  );
}

export function hasUnstagedChanges(file: FileStatus): boolean {
  return !file.isStaged || file.isPartiallyStaged === true;
}

export interface ReviewedSelection {
  readonly branch: string;
  readonly head: string | null;
  readonly paths: ReadonlySet<string>;
}

export function matchesReviewedSelection(
  selection: ReviewedSelection,
  status: GitStatusResponse | null,
  staged: ReadonlySet<string>,
): boolean {
  return !!status?.gitAvailable && selection.branch === status.branch &&
    selection.head === (status.headSha ?? null) && selection.paths.size > 0 &&
    selection.paths.size === staged.size && !status.files.some(file => file.isPartiallyStaged) &&
    Array.from(selection.paths).every(path => staged.has(path));
}

export function generateCommitMessage(files: FileStatus[]): string {
  const scope = "review";

  if (files.length === 0) {
    return `chore(${scope}): update workspace`;
  }

  if (files.length === 1) {
    return `chore(${scope}): update ${files[0]?.path ?? "workspace"}`;
  }

  return `chore(${scope}): update ${files.length} files`;
}
