import { processFile } from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import type { DiffContent, DiffLine } from "@repo/shared-types";
import { useMemo, type ReactNode } from "react";
import { hideWhitespaceOnlyChanges } from "./desktop-diff-display";

const diffPrefixes = { unchanged: " ", added: "+", deleted: "-" } satisfies Record<DiffLine["type"], string>;

function applyWrappedColumnSpans(container: HTMLElement) {
  // Diffs initially writes these spans as inline markup. Desktop's stylesheet
  // policy blocks that markup, so apply just the generated row counts via CSSOM.
  const columns = container.shadowRoot?.querySelectorAll<HTMLElement>(
    'pre[data-overflow="wrap"] code > [data-gutter], pre[data-overflow="wrap"] code > [data-content]',
  );
  for (const column of columns ?? []) {
    const span = /^grid-row:\s*(span [1-9]\d*);?$/.exec(column.getAttribute("style") ?? "")?.[1];
    if (span) column.style.setProperty("grid-row", span);
  }
}

export function DesktopDiffScroll({ children, className }: { children: ReactNode; className: string }) {
  return <Virtualizer className={`desktop-diff-scroll ${className}`}>{children}</Virtualizer>;
}

export function DesktopDiffPatch({ diff, split, wordWrap, ignoreWhitespace }: {
  diff: DiffContent;
  split: boolean;
  wordWrap: boolean;
  ignoreWhitespace: boolean;
}) {
  const patch = useMemo(() => {
    if (diff.isBinary || diff.hunks.length === 0) return undefined;
    const visible = ignoreWhitespace ? hideWhitespaceOnlyChanges(diff) : diff;
    if (visible.hunks.length === 0) return undefined;
    // The app already has a scoped, parsed patch. Keep filenames out of the patch
    // syntax so a path with tabs or newlines cannot change the rendered hunks.
    const lines = [`--- ${diff.isNewFile ? "/dev/null" : "before"}`, `+++ ${diff.isDeleted ? "/dev/null" : "after"}`];
    for (const hunk of visible.hunks) {
      lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
      for (const line of hunk.lines) lines.push(diffPrefixes[line.type] + line.content);
    }
    const parsed = processFile(lines.join("\n") + "\n");
    if (!parsed) return undefined;
    return {
      ...parsed,
      name: diff.isDeleted ? diff.oldPath : diff.newPath,
      prevName: diff.oldPath === diff.newPath || diff.isNewFile || diff.isDeleted ? undefined : diff.oldPath,
    };
  }, [diff, ignoreWhitespace]);

  if (!patch) {
    const message = diff.isBinary ? "Binary file changed."
      : ignoreWhitespace && diff.hunks.length > 0 ? "Only whitespace changed."
      : "No patch content is available for this file.";
    return <p className="p-4 text-sm text-zinc-500" role="status">{message}</p>;
  }
  return (
    <FileDiff
      fileDiff={patch}
      className="block min-w-0"
      options={{
        diffStyle: split ? "split" : "unified",
        overflow: wordWrap ? "wrap" : "scroll",
        themeType: "dark",
        disableFileHeader: true,
        hunkSeparators: "metadata",
        onPostRender: wordWrap ? applyWrappedColumnSpans : undefined,
      }}
    />
  );
}
