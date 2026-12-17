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

export async function searchLocalWorkspace(
  action: "glob" | "grep",
  payload: Record<string, unknown>,
  list: (path: string) => Promise<Directory>,
  read: (path: string) => Promise<string>,
) {
  const grep =
    action === "grep" ? GREP_TOOL_INPUT_SCHEMA.parse(payload) : undefined;
  const input = grep ?? GLOB_TOOL_INPUT_SCHEMA.parse(payload);
  const glob = grep ? grep.glob : input.pattern;
  const normalize = (text: string) =>
    grep?.caseSensitive ? text : text.toLowerCase();
  const needle = normalize(input.pattern);
  const root = input.path || ".";
  const pending = [root];
  const results: string[] = [];
  let truncated = false,
    bytes = 0,
    files = 0,
    outputBytes = 0;
  function add(line: string): boolean {
    outputBytes += Buffer.byteLength(line) + 1;
    if (
      results.length >= (input.maxResults ?? MAX_TOOL_SEARCH_RESULTS) ||
      outputBytes > 24000
    ) {
      truncated = true;
      return false;
    }
    results.push(line);
    return true;
  }
  // Breadth first so one deep package cannot consume the whole scan.
  scan: for (let i = 0; i < pending.length; i++) {
    const directory = pending[i]!;
    const page = await list(directory);
    if (page.path !== directory)
      throw new Error("Search directory receipt mismatch");
    // Follow only entries validated by the bounded listing formatter.
    const listing = formatLocalDirectory(page);
    truncated ||= listing.truncated;
    for (const entry of page.entries.slice(0, listing.metadata.returnedEntries)) {
      if (
        entry.name.startsWith(".") ||
        isReservedNativeWorkspacePath(entry.name) ||
        /[\r\n]/.test(entry.name) ||
        entry.unavailableReason
      )
        continue;
      if (entry.kind === "directory" && !excluded.has(entry.name)) {
        if (pending.length < 256) pending.push(entry.path);
        else truncated = true;
      }
      if (entry.kind !== "file" || isPrivatePlanPath(entry.name))
        continue;
      const relative =
        root === "." ? entry.path : entry.path.slice(root.length + 1);
      if (glob && !matches(glob, relative)) continue;
      if (!grep) {
        if (!add(JSON.stringify(entry.path))) break scan;
        continue;
      }
      if (entry.bytes > 512 * 1024) {
        truncated = true;
        continue;
      }
      if (++files > 512 || bytes + entry.bytes > 16 * 1024 * 1024) {
        truncated = true;
        break scan;
      }
      let content: string;
      try {
        content = await read(entry.path);
      } catch (error) {
        if (error instanceof NativeFilesystemError && error.code === 5) {
          truncated = true;
          continue;
        }
        throw error;
      }
      bytes += Buffer.byteLength(content);
      if (bytes > 16 * 1024 * 1024) {
        truncated = true;
        break scan;
      }
      if (content.includes("\0")) continue;
      let line = 0;
      for (const text of content.split("\n")) {
        line++;
        const index = normalize(text).indexOf(needle);
        if (index < 0) continue;
        if (
          !add(
            JSON.stringify({
              path: entry.path,
              line,
              text: text.slice(Math.max(0, index - 100), index + 250),
            }),
          )
        )
          break scan;
      }
    }
  }
  return {
    output: [
      `[${action}] matches=${results.length} truncated=${truncated}`,
      ...results,
      ...(truncated
        ? ["Partial search. Narrow the path or glob to continue."]
        : []),
    ].join("\n"),
    metadata: { truncated, matches: results.length },
  };
}
