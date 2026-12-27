import { useLayoutEffect } from "react";
import type { DiffReview } from "./useCommitDiffReview";
import { DiffViewer } from "@legioncode/client-ui";
import type { FileStatus } from "@repo/shared-types";
import { useGitDiff } from "../../hooks/useGitDiff";
import { hasUnstagedChanges } from "./reviewFileMappers";

export function LiveCommitFiles({ files, review }: { files: FileStatus[]; review: DiffReview }) {
  const { expanded, visited, toggle, block } = review;
  return (
    <ul className="max-h-64 overflow-auto">
      {files.map(file => (
        <li key={file.path}>
          <button type="button" aria-expanded={expanded === file.path}
            className="flex w-full justify-between gap-2 py-1 text-left"
            onClick={() => toggle(file.path)}>
            <span className="break-all whitespace-pre-wrap">{file.path}</span>
            <span className="shrink-0 text-zinc-400">
              {file.status} · {file.isPartiallyStaged ? "partially staged" : file.isStaged ? "staged" : "unstaged"}
            </span>
          </button>
          {visited.has(file.path) && <>
            {file.isStaged && <FileDiff file={file} staged open={expanded === file.path} block={block} />}
            {hasUnstagedChanges(file) && <FileDiff file={file} staged={false} open={expanded === file.path} block={block} />}
          </>}
        </li>
      ))}
    </ul>
  );
}

function FileDiff({ file, staged, open, block }: {
  file: FileStatus;
  staged: boolean;
  open: boolean;
  block: DiffReview["block"];
}) {
  const { fetch, diff, error } = useGitDiff();
  const side = staged ? "Staged" : "Unstaged";
  // Invalidate the prior patch before painting a refreshed status row.
  useLayoutEffect(() => { void fetch(file.path, staged); }, [fetch, file, staged]);
  useLayoutEffect(() => {
    if (!diff || error) return block();
  }, [block, diff, error]);

  if (error) return (
    <div role="alert">
      {side} diff unavailable. {error}{" "}
      <button type="button" onClick={() => void fetch(file.path, staged)}>Retry diff</button>
    </div>
  );
  if (!diff) return <p role="status">Loading {side.toLowerCase()} changes…</p>;
  if (!open) return null;
  return (
    <div>
      <p>{side}</p>
      <DiffViewer diff={diff} />
    </div>
  );
}
