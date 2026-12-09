import { processFile } from "@pierre/diffs";
import { File, FileDiff, Virtualizer } from "@pierre/diffs/react";
import type { DiffContent, DiffLine } from "@repo/shared-types";
import { useMemo, type ReactNode } from "react";
import { hideWhitespaceOnlyChanges } from "./desktop-diff-display";

const codeOptions = {
  theme: "github-dark-high-contrast",
  themeType: "dark",
  disableFileHeader: true,
} as const;

const diffPrefixes = { unchanged: " ", added: "+", deleted: "-" } satisfies Record<DiffLine["type"], string>;

function applyRenderedCodeStyles(container: HTMLElement) {
  // The desktop style policy blocks Diffs' generated inline markup. Apply the
  // known grid spans and syntax colors as individual CSS properties.
  const root = container.shadowRoot;
  if (!root) return;
  const columns = root.querySelectorAll<HTMLElement>(
    'pre[data-overflow="wrap"] code > [data-gutter], pre[data-overflow="wrap"] code > [data-content]',
  );
  for (const column of columns) {
    const span = /^grid-row:\s*(span [1-9]\d*);?$/.exec(column.getAttribute("style") ?? "")?.[1];
    if (span) column.style.setProperty("grid-row", span);
  }
  for (const token of root.querySelectorAll<HTMLElement>("[data-line] span[style]")) {
    const color = /(?:^|;)\s*color:\s*(#[0-9a-f]{6}(?:[0-9a-f]{2})?)(?:;|$)/i.exec(token.getAttribute("style") ?? "")?.[1];
    if (color) token.style.color = color;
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
        ...codeOptions,
        theme: "pierre-dark",
        diffStyle: split ? "split" : "unified",
        overflow: wordWrap ? "wrap" : "scroll",
        hunkSeparators: "metadata",
        onPostRender: applyRenderedCodeStyles,
      }}
    />
  );
}

export function DesktopCodePreview({ path, content, wordWrap }: {
  path: string;
  content: string;
  wordWrap: boolean;
}) {
  const file = useMemo(() => ({ name: path, contents: content }), [path, content]);

  return (
    <Virtualizer className="desktop-file-code h-full overflow-auto">
      <File
        file={file}
        className="block min-w-0"
        options={{
          ...codeOptions,
          overflow: wordWrap ? "wrap" : "scroll",
          onPostRender: applyRenderedCodeStyles,
        }}
      />
    </Virtualizer>
  );
}
