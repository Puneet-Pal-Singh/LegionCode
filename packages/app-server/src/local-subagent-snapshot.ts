import type { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { isSubagentSource } from "@repo/platform-protocol";
const SENSITIVE = /-----BEGIN [^\n]*PRIVATE KEY-----|(?:api[_-]?key|password|secret|access[_-]?token)\s*["']?\s*[:=]\s*["'][^"']{8,}|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}/iu;


type File = Awaited<ReturnType<NativeFilesystemBridge["readFile"]>>;

/** Only reuse eligible reads made by the parent through its authorized bridge.
 * Once the first child starts, all siblings see exactly the same bytes. */
export function createSubagentSnapshot() {
  const files = new Map<string, File>();
  let frozen = false;
  let bytes = 0;
  return {
    remember(file: File) {
      if (frozen || !isSubagentSource(file.path) || file.content.includes("\0") || SENSITIVE.test(file.content)) return;
      const size = bytes + file.bytes - (files.get(file.path)?.bytes ?? 0);
      if (size > 512 * 1024 || (files.size >= 8 && !files.has(file.path))) return;
      files.set(file.path, Object.freeze({ path: file.path, content: file.content, bytes: file.bytes }));
      bytes = size;
    },
    freeze() {
      frozen = true;
      return [...files.keys()];
    },
    async readFile({ path, signal }: { path: string; signal: AbortSignal }) {
      signal.throwIfAborted();
      const file = files.get(path);
      if (!frozen || !file) throw new Error("Only the attached source files are available.");
      return file;
    },
  };
}
