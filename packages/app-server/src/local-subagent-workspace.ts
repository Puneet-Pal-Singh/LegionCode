import { NativeFilesystemError, type NativeFilesystemBridge, type NativeDirectoryEntry } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { sanitizeRuntimeEventText } from "@legioncode/execution-engine/runtime/events/RuntimeEventSanitizer";
import type { createChildPolicy } from "./local-subagent-policy.js";

export type ChildFilesystem = Pick<NativeFilesystemBridge, "readFile" | "listDirectory">;

const sensitive = /-----BEGIN [^\n]*PRIVATE KEY-----|(?:api[_-]?key|password|secret|access[_-]?token|authorization|credential)\s*["']?\s*[:=]\s*["'][^"']{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/iu;

export const childSourceByteLimit = 512 * 1024;

// Event redaction treats a permission port's type annotation like an HTTP
// header. Exclude only these typed references from the screening copy. Never
// exempt quoted values, header fields or the contents of the source itself.
const permissionReference = /\b(?:const authorization|toolAuthorization)(?=\s*:\s*(?:ToolAuthorizationPort|NonNullable<RuntimeKernelDependencies\["toolAuthorization"\]>|policy\.authorization)\s*[,;=])/gu;

export function safeChildSource(content: string, path: string): boolean {
  if (Buffer.byteLength(content) > childSourceByteLimit || content.includes("\0") || sensitive.test(content)) return false;
  const screened = /\.[cm]?tsx?$/iu.test(path) ? content.replace(permissionReference, "permissionPort") : content;
  return sanitizeRuntimeEventText(screened) === screened;
}

function denied(): never {
  throw new NativeFilesystemError(5, "Source unavailable for child inspection");
}

/** One child, one held root. No raw pages, native cursors or unscreened
 * content are forwarded to the provider or the lifecycle writer. */
export function createChildWorkspace(
  filesystem: ChildFilesystem,
  permits: ReturnType<typeof createChildPolicy>["permits"],
): ChildFilesystem {
  return {
    async readFile(input) {
      const { path, signal } = input;
      if (!await permits(path, false, signal)) denied();
      const file = await filesystem.readFile(input);
      signal.throwIfAborted();
      if (file.path !== path || file.bytes !== Buffer.byteLength(file.content) || !safeChildSource(file.content, path) ||
          !await permits(path, false, signal)) denied();
      return file;
    },
    async listDirectory(input) {
      const { path, signal } = input;
      if (!await permits(path, true, signal)) denied();
      const page = await filesystem.listDirectory(input);
      signal.throwIfAborted();
      if (page.path !== path || page.entries.length > 200) denied();
      const entries: NativeDirectoryEntry[] = [];
      for (const entry of page.entries) {
        if (entry.unavailableReason || (entry.kind !== "file" && entry.kind !== "directory")) continue;
        if (entry.name.includes("/") || entry.path !== (path === "." ? entry.name : path + "/" + entry.name)) denied();
        if (await permits(entry.path, entry.kind === "directory", signal)) entries.push(entry);
      }
      if (!await permits(path, true, signal)) denied();
      return { ...page, entries };
    },
  };
}
