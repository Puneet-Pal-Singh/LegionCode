import { processFile, type AnnotationSide, type DiffLineAnnotation, type FileDiff as DiffViewer } from "@pierre/diffs";
import { File, FileDiff, Virtualizer } from "@pierre/diffs/react";
import type { DiffContent, DiffHunk, DiffLine } from "@repo/shared-types";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { foldUnchangedLines, hideWhitespaceOnlyChanges } from "./desktop-diff-display.js";
import { FileTypeChange } from "./FileTypeChange.js";
import { DesktopDiffComment, type DiffCommentNote, type DiffCommentThread } from "./DesktopDiffComment.js";
import type { DiffMatch } from "./DesktopDiffFind.js";
import { clearDiffHighlight, revealDiffMatch } from "./desktop-diff-find-render.js";

const codeOptions = {
  theme: "pierre-dark",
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

let diffRowColors: CSSStyleSheet | undefined;

function applyRenderedDiffStyles(container: HTMLElement) {
  const root = container.shadowRoot;
  if (root) {
    if (!diffRowColors) {
      diffRowColors = new CSSStyleSheet();
      // Diffs normally blends the supplied colors into the editor background.
      // Use the supplied shade directly for each changed line and its gutter.
      diffRowColors.replaceSync(`
        [data-background] :is([data-line-type="change-addition"], [data-line-type="change-deletion"]) {
          --mix-dark: 0%;
        }
        ::highlight(legion-diff-match) {
          background-color: #dfab44;
          color: #18130a;
        }
      `);
    }
    if (!root.adoptedStyleSheets.includes(diffRowColors)) {
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, diffRowColors];
    }
  }
  applyRenderedCodeStyles(container);
}

export function DesktopDiffScroll({ children, className }: { children: ReactNode; className: string }) {
  return <Virtualizer className={`desktop-diff-scroll ${className}`}>{children}</Virtualizer>;
}

function parsePatch(diff: DiffContent, hunks: readonly DiffHunk[], fullHunk?: DiffHunk) {
  // Keep workspace paths out of the patch syntax.
  const lines = [`--- ${diff.isNewFile ? "/dev/null" : "before"}`, `+++ ${diff.isDeleted ? "/dev/null" : "after"}`];
  for (const hunk of hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) lines.push(diffPrefixes[line.type] + line.content);
  }
  const parsed = processFile(lines.join("\n") + "\n", fullHunk ? {
    oldFile: { name: "before", contents: fullHunk.lines.filter((line) => line.type !== "added").map((line) => line.content + "\n").join("") },
    newFile: { name: "after", contents: fullHunk.lines.filter((line) => line.type !== "deleted").map((line) => line.content + "\n").join("") },
  } : undefined);
  if (!parsed) return undefined;
  return {
    ...parsed,
    name: diff.isDeleted ? diff.oldPath : diff.newPath,
    prevName: diff.oldPath === diff.newPath || diff.isNewFile || diff.isDeleted ? undefined : diff.oldPath,
  };
}

export function DesktopDiffPatch({
  diff, split, wordWrap, ignoreWhitespace, fullContext = false, searchMatch, threads, onThreadChange, onQueueNotes, queuedIds, onRemoveDraft,
}: {
  diff: DiffContent;
  split: boolean;
  wordWrap: boolean;
  ignoreWhitespace: boolean;
  fullContext?: boolean;
  searchMatch?: DiffMatch;
  threads: readonly DiffCommentThread[];
  onThreadChange: (thread: DiffCommentThread) => void;
  onQueueNotes?: (thread: DiffCommentThread, notes: readonly DiffCommentNote[]) => boolean;
  queuedIds?: ReadonlySet<string>;
  onRemoveDraft?: (ids: readonly string[]) => void;
}) {
  const [expandedContext, setExpandedContext] = useState(false);
  const [contextReset, setContextReset] = useState(0);
  const [expandedBlock, setExpandedBlock] = useState(false);
  const visible = useMemo(() => ignoreWhitespace ? hideWhitespaceOnlyChanges(diff) : diff, [diff, ignoreWhitespace]);
  const folded = useMemo(() => foldUnchangedLines(visible.hunks), [visible]);
  const firstHunk = diff.hunks[0];
  const fullHunk = fullContext && diff.hunks.length === 1 && firstHunk?.oldStart === 1 && firstHunk.newStart === 1
    ? firstHunk : undefined;
  const patch = useMemo(() => {
    if ((diff.isBinary && !diff.typeChange) || !visible.hunks.length) return undefined;
    return parsePatch(diff, expandedContext || searchMatch ? visible.hunks : folded.hunks, fullHunk);
  }, [diff, visible, folded, fullHunk, expandedContext, Boolean(searchMatch)]);
  const rendered = useRef<{ node: HTMLElement; viewer: DiffViewer<DiffCommentThread> } | null>(null);
  const activeMatch = useRef(searchMatch);
  const revealed = useRef<DiffMatch>(undefined);
  useLayoutEffect(() => {
    activeMatch.current = searchMatch;
    if (!searchMatch) return;
    const frame = requestAnimationFrame(() => {
      const current = rendered.current;
      if (current && revealDiffMatch(current.node, current.viewer, searchMatch, revealed.current !== searchMatch)) {
        revealed.current = searchMatch;
      }
    });
    return () => { cancelAnimationFrame(frame); clearDiffHighlight(); };
  }, [searchMatch, patch, split, wordWrap]);

  const [composer, setComposer] = useState<Omit<DiffLineAnnotation, "metadata"> | null>(null);
  const annotations = useMemo(() => {
    const comments = threads.map((thread) => ({
      side: thread.side, lineNumber: thread.lineNumber, metadata: thread,
    }));
    if (!composer || comments.some(({ side, lineNumber }) =>
      side === composer.side && lineNumber === composer.lineNumber)) return comments;
    return [...comments, { ...composer, metadata: { ...composer, notes: [], resolved: false } }];
  }, [threads, composer]);
  const openComment = (lineNumber: number, side: AnnotationSide) => setComposer({ lineNumber, side });

  if (!patch) {
    if (diff.typeChange) return <>
      <FileTypeChange diff={diff} />
      {diff.hunks.length > 0 && <p role="alert">Unable to display the file type change.</p>}
    </>;
    const message = diff.isBinary ? "Binary file changed."
      : ignoreWhitespace && diff.hunks.length > 0 ? "Only whitespace changed."
      : "No patch content is available for this file.";
    return <p className="p-4 text-sm text-zinc-500" role="status">{message}</p>;
  }
  const canCollapse = expandedContext || expandedBlock;
  return (
    <div tabIndex={0} aria-label="File diff" role="region"
      onPointerDownCapture={(event) => {
        if (event.nativeEvent.composedPath().some((node) => node instanceof HTMLElement && node.hasAttribute("data-line"))) {
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
      onClickCapture={(event) => {
        if (fullHunk && event.nativeEvent.composedPath().some((node) =>
          node instanceof Element && (node.hasAttribute("data-expand-button") || node.hasAttribute("data-unmodified-lines"))
        )) setExpandedBlock(true);
      }}>
      <FileTypeChange diff={diff} />
      {folded.hiddenLines > 0 && !searchMatch ? (
        <div className="flex justify-end px-3 py-1">
          <button type="button" className="rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            onClick={() => {
              if (expandedBlock) setContextReset((value) => value + 1);
              setExpandedBlock(false);
              setExpandedContext(!canCollapse);
            }}>
            {canCollapse ? "Collapse unchanged lines" : `Show ${folded.hiddenLines.toLocaleString()} unmodified ${folded.hiddenLines === 1 ? "line" : "lines"}`}
          </button>
        </div>
      ) : null}
      <FileDiff
        key={contextReset}
        fileDiff={patch}
        lineAnnotations={annotations}
        selectedLines={composer && { start: composer.lineNumber, end: composer.lineNumber, side: composer.side }}
        renderAnnotation={({ metadata, lineNumber, side }) => (
          <DesktopDiffComment
            thread={metadata}
            composing={composer?.lineNumber === lineNumber && composer.side === side}
            onReply={() => openComment(lineNumber, side)}
            onDismiss={() => setComposer(null)}
            onChange={onThreadChange}
            onQueue={onQueueNotes && ((notes) => onQueueNotes(metadata, notes))}
            queuedIds={queuedIds}
            onRemoveDraft={onRemoveDraft}
          />
        )}
        className="block min-w-0"
        options={{
          ...codeOptions,
          diffStyle: split ? "split" : "unified",
          overflow: wordWrap ? "wrap" : "scroll",
          hunkSeparators: fullHunk ? "line-info" : "metadata",
          enableGutterUtility: true,
          onGutterUtilityClick: ({ start, side }) => { if (side) openComment(start, side); },
          onLineNumberClick: ({ lineNumber, annotationSide }) => openComment(lineNumber, annotationSide),
          onPostRender: (node, viewer, phase) => {
            if (phase === "unmount") return;
            applyRenderedDiffStyles(node);
            rendered.current = { node, viewer };
            const match = activeMatch.current;
            if (match && revealDiffMatch(node, viewer, match, revealed.current !== match)) {
              revealed.current = match;
            }
          },
        }}
      />
    </div>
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
