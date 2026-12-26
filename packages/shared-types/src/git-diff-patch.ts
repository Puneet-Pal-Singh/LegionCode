import type { DiffContent, DiffHunk } from "./git.js";

const HUNK_HEADER_PATTERN =
  /^@@ -(?<oldStart>\d+)(?:,(?<oldLines>\d+))? \+(?<newStart>\d+)(?:,(?<newLines>\d+))? @@(?<header>[^\n]*)$/u;

// Git abbreviates object IDs. A patch cut off after the index is only a
// complete empty-file change when its blob matches the empty SHA-1 or SHA-256.
const EMPTY_BLOBS = [
  "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
  "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813",
];

/** Live review expects one complete file and renders its own line markers. */
export function buildDiffContentFromPatch(
  patch: string,
  path?: string,
): DiffContent | null {
  if (!patch.startsWith("diff --git ") || patch.includes("\ndiff --git ")) {
    return null;
  }
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  // Only retained patches carry encoded binaries. Live Git emits a summary.
  if (lines.includes("GIT binary patch")) return null;
  const body = lines.findIndex(line => line.startsWith("@@"));
  const header = body < 0 ? lines : lines.slice(0, body);
  const paths = readPatchPaths(header);
  const declared = readPatchPaths([header[0] ?? ""]);
  if (!paths || !declared) return null;
  if (paths.oldPath === paths.newPath &&
      (declared.oldPath !== paths.oldPath || declared.newPath !== paths.newPath)) {
    return null;
  }
  if (paths.oldPath !== paths.newPath && !header.some(line => /^(?:rename|copy) from /u.test(line))) {
    return null;
  }

  // Git's no-index operand for a literal dash is ./- to avoid reading stdin.
  const oldPath = paths.oldPath === "./-" ? "-" : paths.oldPath;
  const newPath = paths.newPath === "./-" ? "-" : paths.newPath;
  if (!oldPath || !newPath || (path !== undefined && path !== oldPath && path !== newPath)) {
    return null;
  }

  const isNewFile = header.some(line => /^new file mode [0-7]{6}$/u.test(line));
  const isDeleted = header.some(line => /^deleted file mode [0-7]{6}$/u.test(line));
  const isBinary = header.some(line => /^Binary files .+ differ$/u.test(line));
  if (isNewFile && isDeleted) return null;

  const hunks = parseHunks(lines, "live");
  if (hunks.length) {
    const [from, to] = header.slice(-2);
    if (isBinary || !from?.startsWith("--- ") || !to?.startsWith("+++ ") ||
        (from === "--- /dev/null") !== isNewFile || (to === "+++ /dev/null") !== isDeleted) {
      return null;
    }
    if (header.slice(0, -2).some(line => /^[+-]/u.test(line))) return null;
  } else if (!isBinary) {
    // Empty creations/deletions and metadata-only changes have no text headers.
    if (header.some(line => /^[+-]/u.test(line))) return null;
    if (isNewFile || isDeleted) {
      const index = /^index ([a-f0-9]+)\.\.([a-f0-9]+)$/u.exec(header.at(-1) ?? "");
      if (!index) return null;
      const absent = isNewFile ? index[1] : index[2];
      const blob = isNewFile ? index[2] : index[1];
      if (!absent || !/^0{4,}$/u.test(absent) || !blob || blob.length < 4 ||
          !EMPTY_BLOBS.some(id => id.startsWith(blob))) return null;
    } else if (!header.some(line => /^(?:rename to |copy to |new mode )/u.test(line))) {
      return null;
    }
  }
  return { oldPath, newPath, hunks, isBinary, isNewFile, isDeleted };
}

/** One index for consumers that need to read multiple paths from the same patch. */
export function createDiffContentReader(patch: string): (path: string) => DiffContent | null {
  const byOldPath = new Map<string, FilePatch>();
  const byNewPath = new Map<string, FilePatch>();
  for (const file of splitFilePatches(patch)) {
    if (!byOldPath.has(file.oldPath)) byOldPath.set(file.oldPath, file);
    if (!byNewPath.has(file.newPath)) byNewPath.set(file.newPath, file);
  }
  // The path index retains every file for the lifetime of the turn. Permit
  // parsed line objects to be collected once the last viewer releases them.
  const parsed = new WeakMap<FilePatch, WeakRef<DiffContent>>();
  return (path) => {
    const file = byNewPath.get(path) ?? byOldPath.get(path);
    if (!file) return null;
    const existing = parsed.get(file)?.deref();
    if (existing) return existing;
    const diff = toDiffContent(file);
    parsed.set(file, new WeakRef(diff));
    return diff;
  };
}

/** Parse a bounded multi-file patch when the server supplies no separate file list. */
export function readPatchDiffs(patch: string): DiffContent[] {
  return splitFilePatches(patch).map(toDiffContent);
}

function toDiffContent(filePatch: FilePatch): DiffContent {
  const lines = filePatch.text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return {
    oldPath: filePatch.oldPath,
    newPath: filePatch.newPath,
    hunks: parseHunks(lines),
    isBinary: lines.some((line) => line.startsWith("Binary files ") || line === "GIT binary patch"),
    isNewFile: lines.some((line) => /^new file mode [0-7]{6}$/u.test(line)),
    isDeleted: lines.some((line) => /^deleted file mode [0-7]{6}$/u.test(line)),
  };
}

interface FilePatch {
  readonly oldPath: string;
  readonly newPath: string;
  readonly text: string;
}

function splitFilePatches(patch: string): FilePatch[] {
  const patches: FilePatch[] = [];
  // Index headers only. A long patch should not allocate a string and a
  // retained array slot per line in every unopened file.
  for (const text of patch.split(/\r?\n(?=diff --git )/u)) {
    if (!text.startsWith("diff --git ")) continue;
    const end = text.search(/\r?\n(?:@@ |GIT binary patch)/u);
    const header = end < 0 ? text : text.slice(0, end);
    const paths = readPatchPaths(header.split(/\r?\n/u));
    if (paths) patches.push({ ...paths, text });
  }
  return patches;
}

function readPatchPaths(
  lines: readonly string[],
): Pick<FilePatch, "oldPath" | "newPath"> | null {
  // Binary, rename-only and mode-only patches have no ---/+++ headers.
  const header = /^diff --git ("(?:[^"\\]|\\.)*"|a\/.*?) ("(?:[^"\\]|\\.)*"|b\/.*)$/u.exec(lines[0] ?? "");
  const unchangedPaths = /^diff --git a\/(.*) b\/\1$/u.exec(lines[0] ?? "");
  const oldPath = readPathLine(lines, "--- ", "a/")
    ?? readPathLine(lines, "rename from ", "")
    ?? readPathLine(lines, "copy from ", "")
    ?? unchangedPaths?.[1]
    ?? (header?.[1] ? stripQuotedPath(header[1], "a/") : null);
  const newPath = readPathLine(lines, "+++ ", "b/")
    ?? readPathLine(lines, "rename to ", "")
    ?? readPathLine(lines, "copy to ", "")
    ?? unchangedPaths?.[1]
    ?? (header?.[2] ? stripQuotedPath(header[2], "b/") : null);
  if (!oldPath && !newPath) {
    return null;
  }
  return {
    oldPath: oldPath ?? newPath ?? "",
    newPath: newPath ?? oldPath ?? "",
  };
}

function readPathLine(
  lines: readonly string[],
  prefix: string,
  gitPrefix: string,
): string | null {
  const line = lines.find((candidate) => candidate.startsWith(prefix));
  if (!line || line === `${prefix}/dev/null`) {
    return null;
  }
  // Git terminates an unquoted filename containing spaces with a tab.
  return stripQuotedPath(line.slice(prefix.length).replace(/\t$/u, ""), gitPrefix);
}

function stripQuotedPath(value: string, gitPrefix: string): string {
  const unquoted = value.startsWith('"') && value.endsWith('"')
    ? decodeQuotedGitPath(value.slice(1, -1))
    : value;
  return unquoted.startsWith(gitPrefix)
    ? unquoted.slice(gitPrefix.length)
    : unquoted;
}

// Git core.quotePath encodes UTF-8 bytes as octal, rather than JSON escapes.
function decodeQuotedGitPath(value: string): string {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const escapes: Record<string, string> = {
    a: "\u0007", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r",
    '"': '"', "\\": "\\",
  };
  for (let index = 0; index < value.length;) {
    if (value[index] === "\\") {
      const octal = /^[0-7]{1,3}/u.exec(value.slice(index + 1));
      if (octal) {
        bytes.push(Number.parseInt(octal[0], 8));
        index += octal[0].length + 1;
        continue;
      }
      const escaped = value[index + 1];
      if (escaped !== undefined && escapes[escaped] !== undefined) {
        bytes.push(...encoder.encode(escapes[escaped]));
        index += 2;
        continue;
      }
    }
    const character = String.fromCodePoint(value.codePointAt(index)!);
    bytes.push(...encoder.encode(character));
    index += character.length;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseHunks(lines: readonly string[], format: "prefixed" | "live" = "prefixed"): DiffHunk[] {
  const live = format === "live";
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLineNumber = 0;
  let newLineNumber = 0;

  function checkRange() {
    if (live && current && (
      oldLineNumber !== current.oldStart + current.oldLines ||
      newLineNumber !== current.newStart + current.newLines ||
      !current.lines.some(line => line.type !== "unchanged")
    )) {
      throw new Error("Incomplete or inconsistent Git diff hunk");
    }
  }

  for (const line of lines) {
    const header = HUNK_HEADER_PATTERN.exec(line);
    if (header?.groups) {
      checkRange();
      current = createHunk(header.groups);
      if (live && (!Number.isSafeInteger(current.oldStart + current.oldLines) ||
          !Number.isSafeInteger(current.newStart + current.newLines) ||
          (!current.oldStart && current.oldLines) || (!current.newStart && current.newLines))) {
        throw new Error("Invalid Git diff line range");
      }
      if (live && hunks.length && (current.oldStart + Number(!current.oldLines) < oldLineNumber ||
          current.newStart + Number(!current.newLines) < newLineNumber)) {
        throw new Error("Overlapping Git diff hunks");
      }
      oldLineNumber = current.oldStart;
      newLineNumber = current.newStart;
      hunks.push(current);
      continue;
    }
    if (live && line.startsWith("@@")) throw new Error("Invalid Git diff hunk header");
    if (!current || (live ? line === "\\ No newline at end of file" : line.startsWith("\\ No newline"))) {
      continue;
    }
    const content = live ? line.slice(1) : line;
    if (line.startsWith("+")) {
      current.lines.push({
        type: "added",
        content,
        newLineNumber: newLineNumber++,
      });
      continue;
    }
    if (line.startsWith("-")) {
      current.lines.push({
        type: "deleted",
        content,
        oldLineNumber: oldLineNumber++,
      });
      continue;
    }
    if (live && !line.startsWith(" ")) throw new Error("Invalid Git diff line");
    current.lines.push({
      type: "unchanged",
      content,
      oldLineNumber: oldLineNumber++,
      newLineNumber: newLineNumber++,
    });
  }

  checkRange();
  return hunks;
}

function createHunk(groups: Record<string, string | undefined>): DiffHunk {
  return {
    oldStart: Number(groups.oldStart),
    oldLines: Number(groups.oldLines ?? "1"),
    newStart: Number(groups.newStart),
    newLines: Number(groups.newLines ?? "1"),
    lines: [],
    header: `@@ -${groups.oldStart}${groups.oldLines ? `,${groups.oldLines}` : ""} +${groups.newStart}${groups.newLines ? `,${groups.newLines}` : ""} @@${groups.header ?? ""}`,
  };
}
