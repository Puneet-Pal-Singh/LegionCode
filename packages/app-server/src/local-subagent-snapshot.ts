import type { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

import { isSubagentSource } from "@repo/platform-protocol";
const SENSITIVE = /-----BEGIN [^\n]*PRIVATE KEY-----|(?:api[_-]?key|password|secret|access[_-]?token)\s*["']?\s*[:=]\s*["'][^"']{8,}|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}/iu;

/** The root captures the explicitly mentioned sources once. No child receives
 * a native handle, a filesystem bridge or a way to expand this set. */
export async function captureSubagentFiles(
  paths: readonly string[], binding: LocalWorkspaceExecutionBinding,
  reader: Pick<NativeFilesystemBridge, "readFile">, signal: AbortSignal,
) {
  if (paths.length > 8) throw new Error("Mention up to eight source files for subagents.");
  const files = new Map<string, Awaited<ReturnType<typeof reader.readFile>>>();
  let bytes = 0;
  for (const path of paths) {
    if (!isSubagentSource(path))
      throw new Error("Subagents can only read mentioned project source files.");
    binding.assertCurrent();
    signal.throwIfAborted();
    const file = await reader.readFile({ path, signal });
    binding.assertCurrent();
    signal.throwIfAborted();
    bytes += file.bytes;
    if (file.path !== path || bytes > 512 * 1024 || file.content.includes("\0") || SENSITIVE.test(file.content))
      throw new Error("Choose smaller text files without sensitive data for subagents.");
    files.set(path, Object.freeze({ path, content: file.content, bytes: file.bytes }));
  }
  return async ({ path, signal: readSignal }: { path: string; signal: AbortSignal }) => {
    readSignal.throwIfAborted();
    const file = files.get(path);
    if (!file) throw new Error("Only the source files mentioned in the task are available.");
    return file;
  };
}
