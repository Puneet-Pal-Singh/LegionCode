import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { MessagePortMain } from "electron";
import { z } from "zod";
import { DesktopOpenWorkspacePathSchema } from "../shared/desktop-api";
import type { LocalAppServerProcessControl } from "@legioncode/app-server/local-process";
import { isReservedNativeWorkspacePath } from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";

export const SavedFoldersRequestSchema = z.object({
  type: z.literal("saved-folders"),
  directory: z.string().max(4096).refine(isAbsolute),
  repository: z.string().min(1).max(140),
}).strict();
export type SavedFoldersRequest = z.infer<typeof SavedFoldersRequestSchema>;
export const SavedFoldersResponseSchema = z.array(z.string().max(4096).refine(isAbsolute));

export const ResolveWorkspaceFileSchema = DesktopOpenWorkspacePathSchema.extend({
  type: z.literal("resolve-workspace-file"),
});
export const WorkspaceFileTargetSchema = z.object({
  path: z.string().refine(isAbsolute),
}).strict();

/** Resolve the project root or a file through the current grant. Only the private Main port receives the path. */
export async function replyWithWorkspaceFileTarget(
  request: z.infer<typeof ResolveWorkspaceFileSchema>,
  port: MessagePortMain,
  bind: NonNullable<LocalAppServerProcessControl["bindWorkspaceFiles"]> | undefined,
): Promise<void> {
  try {
    const root = request.path === ".";
    if (!bind || (!root && isReservedNativeWorkspacePath(request.path))) throw new Error("Workspace file is unavailable");
    const binding = await bind(request.workspaceId);
    let path: string;
    try {
      binding.assertCurrent();
      path = join(binding.filesystemRoot, request.path);
      const [canonical, file, heldRoot, namedRoot] = await Promise.all([
        realpath(path), lstat(path), binding.rootDirectory.stat(), lstat(binding.filesystemRoot),
      ]);
      if (canonical !== path || !(root ? file.isDirectory() : file.isFile()) || !namedRoot.isDirectory() ||
          heldRoot.dev !== namedRoot.dev || heldRoot.ino !== namedRoot.ino) {
        throw new Error("Workspace file is unavailable");
      }
      binding.assertCurrent();
    } finally {
      await binding.close();
    }
    binding.signal.throwIfAborted();
    port.postMessage({ path });
  } catch {
    // An unavailable file is reported by closing the private request port.
  } finally {
    port.close();
  }
}
