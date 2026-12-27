import type { DiffContent } from "@repo/shared-types";

function describeSide(side: NonNullable<DiffContent["typeChange"]>["before"], lines: number) {
  const kind = side.mode === "120000" ? "Symbolic link" : side.mode === "100755" ? "Executable file" : "Regular file";
  const range = side.binary ? "binary content hidden" : lines === 0 ? "empty" : lines === 1 ? "line 1" : `lines 1–${lines}`;
  return `${kind} (${side.mode}), ${range}`;
}

export function FileTypeChange({ diff }: { diff: DiffContent }) {
  if (!diff.typeChange) return null;
  const { before, after } = diff.typeChange;
  const [hunk] = diff.hunks;
  return (
    <div className="flex flex-wrap gap-x-2 border-b border-zinc-800 px-4 py-2 text-xs text-zinc-300">
      <span>Before: {describeSide(before, hunk?.oldLines ?? 0)}</span>
      <span>After: {describeSide(after, hunk?.newLines ?? 0)}</span>
    </div>
  );
}
