import { useEffect, useState } from "react";
import { DiffViewer } from "@legioncode/client-ui";
import type { FileStatus } from "@repo/shared-types";
import { useGitDiff } from "../../hooks/useGitDiff";
import { hasUnstagedChanges } from "./reviewFileMappers";

export function LiveCommitFiles({ files }: { files: FileStatus[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <ul className="max-h-64 overflow-auto">
      {files.map(file => (
        <li key={file.path}>
          <button type="button" aria-expanded={expanded === file.path}
            className="flex w-full justify-between gap-2 py-1 text-left"
            onClick={() => setExpanded(expanded === file.path ? null : file.path)}>
            <span className="break-all whitespace-pre-wrap">{file.path}</span>
            <span className="shrink-0 text-zinc-400">
              {file.status} · {file.isPartiallyStaged ? "partially staged" : file.isStaged ? "staged" : "unstaged"}
            </span>
          </button>
          {expanded === file.path && <>
            {file.isStaged && <FileDiff file={file} staged />}
            {hasUnstagedChanges(file) && <FileDiff file={file} staged={false} />}
          </>}
        </li>
      ))}
    </ul>
  );
}

function FileDiff({ file, staged }: { file: FileStatus; staged: boolean }) {
  const { fetch, diff, error } = useGitDiff();
  useEffect(() => { void fetch(file.path, staged); }, [fetch, file, staged]);
  return (
    <div>
      <p>{staged ? "Staged" : "Unstaged"}</p>
      {diff ? <DiffViewer diff={diff} /> : <p>{error ?? "Loading changes…"}</p>}
    </div>
  );
}
