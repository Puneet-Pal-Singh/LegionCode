import type { DiffContent, DiffLine } from "@repo/shared-types";

export function isReviewTestFile(path: string): boolean {
  return /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|spec))\.[^/]+$/i.test(path);
}

export function hideWhitespaceOnlyChanges(diff: DiffContent): DiffContent {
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
