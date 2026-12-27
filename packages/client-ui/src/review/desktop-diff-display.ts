import type { DiffContent, DiffHunk, DiffLine } from "@repo/shared-types";

export function isReviewTestFile(path: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|spec))\.[^/]+$/i.test(path);
}

export function hideWhitespaceOnlyChanges(diff: DiffContent): DiffContent {
  // A link target is a different object even when its text matches the file.
  if (diff.typeChange) return diff;
  return {
    ...diff,
    hunks: diff.hunks.flatMap((hunk) => {
      const lines: DiffLine[] = [];
      let start = 0;
      while (start < hunk.lines.length) {
        const first = hunk.lines[start]!;
        if (first.type === "unchanged") {
          lines.push(first);
          start += 1;
          continue;
        }
        let end = start + 1;
        while (end < hunk.lines.length && hunk.lines[end]!.type !== "unchanged") end += 1;
        const block = hunk.lines.slice(start, end);
        const added = block.filter((line) => line.type === "added");
        const deleted = block.filter((line) => line.type === "deleted");
        const whitespaceOnly = added.length === deleted.length && added.every((line, index) =>
          line.content.replace(/\s/gu, "") === deleted[index]!.content.replace(/\s/gu, ""));
        if (whitespaceOnly) {
          lines.push(...added.map((line, index): DiffLine => ({
            ...line, type: "unchanged", oldLineNumber: deleted[index]!.oldLineNumber,
          })));
        } else {
          lines.push(...block);
        }
        start = end;
      }
      return lines.some((line) => line.type !== "unchanged") ? [{ ...hunk, lines }] : [];
    }),
  };
}

const CONTEXT_LINES = 3;

/** Keep a small window around each change while preserving Git line coordinates. */
export function foldUnchangedLines(hunks: readonly DiffHunk[]) {
  let hiddenLines = 0;
  const folded = hunks.flatMap((hunk) => {
    const windows: { start: number; end: number }[] = [];
    hunk.lines.forEach((line, index) => {
      if (line.type === "unchanged") return;
      const start = Math.max(0, index - CONTEXT_LINES);
      const end = Math.min(hunk.lines.length, index + CONTEXT_LINES + 1);
      const previous = windows.at(-1);
      if (previous && start <= previous.end) previous.end = end;
      else windows.push({ start, end });
    });
    if (!windows.length) return [hunk];

    let index = 0;
    let oldStart = hunk.oldStart;
    let newStart = hunk.newStart;
    hiddenLines += hunk.lines.length - windows.at(-1)!.end;
    return windows.map(({ start, end }) => {
      const skipped = start - index;
      oldStart += skipped;
      newStart += skipped;
      hiddenLines += skipped;
      const lines = hunk.lines.slice(start, end);
      const oldLines = lines.filter((line) => line.type !== "added").length;
      const newLines = lines.filter((line) => line.type !== "deleted").length;
      const section = {
        ...hunk, lines, oldLines, newLines,
        oldStart: oldStart - Number(oldLines === 0 && hunk.oldLines > 0),
        newStart: newStart - Number(newLines === 0 && hunk.newLines > 0),
      };
      index = end;
      oldStart += oldLines;
      newStart += newLines;
      return section;
    });
  });
  return { hunks: folded, hiddenLines };
}
