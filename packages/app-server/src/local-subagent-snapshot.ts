import type { NativeFilesystemBridge } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { isSubagentSource } from "@repo/platform-protocol";
const SENSITIVE = /-----BEGIN [^\n]*PRIVATE KEY-----|(?:api[_-]?key|password|secret|access[_-]?token)\s*["']?\s*[:=]\s*["'][^"']{8,}|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}/iu;


type Read = NativeFilesystemBridge["readWindow"];
type Window = Awaited<ReturnType<Read>>;

/** Retain bounded windows already authorized for the parent. No extra disk reads. */
export function createSubagentSnapshot() {
  const files = new Map<string, Map<string, Window>>();
  let frozen = false;
  let bytes = 0;
  let count = 0;
  return {
    remember({ path, offset, byteColumn }: Parameters<Read>[0], window: Window) {
      if (frozen || !isSubagentSource(path) || !window.content || window.content.includes("\0") ||
          SENSITIVE.test(window.content)) return;
      const windows = files.get(path) ?? new Map<string, Window>();
      const key = offset + ":" + byteColumn;
      if ((!files.has(path) && files.size >= 8) || windows.has(key) || count >= 32) return;
      const size = Buffer.byteLength(window.content, "utf8");
      if (bytes + size > 512 * 1024) return;
      windows.set(key, Object.freeze({ ...window }));
      files.set(path, windows);
      bytes += size;
      count++;
    },
    freeze() {
      frozen = true;
      return [...files].map(([path, windows]) =>
        path + " (offset:byteColumn " + [...windows.keys()].join(", ") + ")");
    },
    async readWindow({ path, signal, offset, byteColumn, limit }: Parameters<Read>[0]) {
      signal.throwIfAborted();
      const window = files.get(path)?.get(offset + ":" + byteColumn);
      if (!frozen || !window) throw new Error("Only the listed source windows are attached.");
      const lines = window.content.split("\n");
      if (lines.length <= limit) return window;
      return { ...window, content: lines.slice(0, limit).join("\n") + "\n", partial: false };
    },
  };
}
