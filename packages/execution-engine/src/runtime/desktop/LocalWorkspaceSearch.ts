import { createHash, randomUUID } from "node:crypto";
import {
  GLOB_TOOL_INPUT_SCHEMA,
  GREP_TOOL_INPUT_SCHEMA,
  MAX_TOOL_SEARCH_RESULTS,
} from "../tools/CodingToolRegistry.js";
import {
  isReservedNativeWorkspacePath,
  NativeFilesystemError,
} from "./NativeFilesystemBridge.js";
import { isPrivatePlanPath } from "../planner/PlanInspectionPath.js";
import { formatLocalDirectory } from "./LocalDirectoryOutput.js";
import { StaleDirectoryPageError } from "./LocalReadOnlyDirectory.js";

type Directory = Parameters<typeof formatLocalDirectory>[0];

const excluded = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  "target",
]);

// Match path segments without compiling provider input into a backtracking regexp.
function matches(pattern: string, path: string): boolean {
  const parts = pattern.split("/");
  const names = path.split("/");
  if (parts.length === 1) return wildcard(pattern, names.at(-1)!);
  const seen = new Set<number>();
  function visit(i: number, j: number): boolean {
    if (i === parts.length) return j === names.length;
    const key = i * (names.length + 1) + j;
    if (seen.has(key)) return false;
    seen.add(key);
    if (parts[i] === "**")
      return visit(i + 1, j) || (j < names.length && visit(i, j + 1));
    return (
      j < names.length && wildcard(parts[i]!, names[j]!) && visit(i + 1, j + 1)
    );
  }
  return visit(0, 0);
}

function wildcard(pattern: string, name: string): boolean {
  let i = 0,
    j = 0,
    star = -1,
    retry = 0;
  while (j < name.length) {
    if (pattern[i] === "*") {
      star = i++;
      retry = j;
    } else if (pattern[i] === "?" || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++retry;
    } else return false;
  }
  while (pattern[i] === "*") i++;
  return i === pattern.length;
}

type SearchRead = string | { readonly skippedBytes: number };
type DirectoryPage<C> = { path: string; cursor?: C };
type Progress<C> = {
  query: string;
  pending: DirectoryPage<C>[];
  index: number;
  line: number;
  skipped: number;
  directoryDigest?: string;
  fileDigest?: string;
};

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Each grant-bound reader owns its resumptions. Never accept a path or an
// offset supplied by the model as a substitute for a verified directory page.
export function createLocalWorkspaceSearch<C = string>() {
  const cursors = new Map<string, Progress<C>>();
  return (scan<C>).bind(null, cursors);
}

function stale() {
  return {
    output: "Search continuation unavailable or changed. Restart without cursor.",
    metadata: { truncated: true, matches: 0, restart: true },
  };
}

async function scan<C>(
  cursors: Map<string, Progress<C>>,
  action: "glob" | "grep",
  payload: Record<string, unknown>,
  list: (path: string, cursor?: C) => Promise<Directory & { currentCursor?: C; nextCursor?: C | null }>,
  read: (path: string) => Promise<SearchRead>,
) {
  const grep =
    action === "grep" ? GREP_TOOL_INPUT_SCHEMA.parse(payload) : undefined;
  const input = grep ?? GLOB_TOOL_INPUT_SCHEMA.parse(payload);
  const glob = grep ? grep.glob : input.pattern;
  const normalize = (text: string) =>
    grep?.caseSensitive ? text : text.toLowerCase();
  const needle = normalize(input.pattern);
  const root = input.path || ".";
  const query = JSON.stringify([action, input.pattern, root, glob, grep?.caseSensitive ?? false]);
  const state: Progress<C> | undefined = input.cursor ? cursors.get(input.cursor) : {
    query, pending: [{ path: root }], index: 0, line: 0, skipped: 0,
  };
  if (!state || state.query !== query) return stale();
  if (input.cursor) cursors.delete(input.cursor);
  const pending = state.pending;
  const results: string[] = [];
  let pages = 0,
    bytes = 0,
    files = 0,
    outputBytes = 0;
  function add(line: string): boolean {
    outputBytes += Buffer.byteLength(line) + 1;
    if (
      results.length >= (input.maxResults ?? MAX_TOOL_SEARCH_RESULTS) ||
      outputBytes > 23500
    ) {
      return false;
    }
    results.push(line);
    return true;
  }
  // Breadth first so one deep package cannot consume the whole scan.
  scan: while (pending.length && pages++ < 64) {
    const directory = pending[0]!;
    let page;
    try {
      page = await list(directory.path, directory.cursor);
    } catch (error) {
      if (error instanceof StaleDirectoryPageError) return stale();
      throw error;
    }
    if (page.path !== directory.path)
      throw new Error("Search directory receipt mismatch");
    // A result limit can pause mid-page, including on the first page.
    if (page.currentCursor) directory.cursor = page.currentCursor;
    const signature = digest(JSON.stringify(page.entries));
    if (state.directoryDigest && state.directoryDigest !== signature) return stale();
    state.directoryDigest = signature;
    for (; state.index < page.entries.length; state.index++) {
      const entry = page.entries[state.index]!;
      // Validate every entry, independent of the display limit on list_files.
      formatLocalDirectory({ path: page.path, entries: [entry], truncated: false });
      if (entry.name.startsWith(".") || isReservedNativeWorkspacePath(entry.name) ||
          /[\r\n]/.test(entry.name) || entry.unavailableReason || isPrivatePlanPath(entry.path)) continue;
      if (entry.kind === "directory" && !excluded.has(entry.name)) {
        if (pending.length < 4096) pending.push({ path: entry.path });
        else state.skipped++;
      }
      if (entry.kind !== "file") continue;
      const relative = root === "." ? entry.path : entry.path.slice(root.length + 1);
      if (glob && !matches(glob, relative)) continue;
      if (files >= 512) break scan;
      if (!grep) {
        files++;
        if (!add(JSON.stringify(entry.path))) break scan;
        continue;
      }
      if (entry.bytes > 512 * 1024) {
        state.skipped++;
        continue;
      }
      if (bytes + entry.bytes > 16 * 1024 * 1024) break scan;
      files++;
      let content: SearchRead;
      try {
        content = await read(entry.path);
      } catch (error) {
        if (!(error instanceof NativeFilesystemError && error.code === 5)) throw error;
        if (state.fileDigest) return stale();
        state.skipped++;
        continue;
      }
      // A growing file can invalidate both the directory receipt and the
      // remaining scan budget between listing and opening the descriptor.
      const actual = typeof content === "string" ? Buffer.byteLength(content) : content.skippedBytes;
      if (actual !== entry.bytes) return stale();
      bytes += actual;
      if (typeof content !== "string" || content.includes("\0")) {
        if (state.fileDigest) return stale();
        state.skipped++;
        continue;
      }
      if (state.fileDigest && state.fileDigest !== digest(content)) return stale();
      const lines = content.split("\n");
      for (; state.line < lines.length; state.line++) {
        const text = lines[state.line]!;
        const index = normalize(text).indexOf(needle);
        if (index < 0) continue;
        if (!add(JSON.stringify({
          path: entry.path, line: state.line + 1,
          text: text.slice(Math.max(0, index - 100), index + 250),
        }))) {
          state.fileDigest = digest(content);
          break scan;
        }
      }
      state.line = 0;
      state.fileDigest = undefined;
    }
    state.index = 0;
    state.directoryDigest = undefined;
    pending.shift();
    if (page.truncated) {
      if (page.nextCursor) pending.unshift({ path: page.path, cursor: page.nextCursor });
      else state.skipped++;
    }
  }
  const nextCursor = pending.length ? randomUUID() : null;
  if (nextCursor) {
    if (cursors.size >= 4) cursors.delete(cursors.keys().next().value!);
    cursors.set(nextCursor, state);
  }
  const truncated = Boolean(nextCursor) || state.skipped > 0;
  return {
    output: [
      `[${action}] matches=${results.length} scanned=${files} skipped=${state.skipped} truncated=${truncated}`,
      ...results,
      ...(nextCursor ? [`Repeat this search with cursor=${nextCursor}`] : []),
      ...(state.skipped ? ["Some entries exceeded limits, were binary or could not be read."] : []),
    ].join("\n"),
    metadata: { truncated, matches: results.length, scanned: files, skipped: state.skipped, nextCursor },
  };
}
