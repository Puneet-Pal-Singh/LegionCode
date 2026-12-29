import { isUtf8 } from "node:buffer";
import { toPublicProtocolError } from "@repo/platform-protocol";
import { restartFileRead } from "./LocalReadFileOutput.js";
import { LinuxReadWindows } from "./LinuxReadWindows.js";
import { readLocalDirectory, type LocalDirectoryCursor } from "./LocalReadOnlyDirectory.js";
import { isReservedNativeWorkspacePath } from "./NativeFilesystemBridge.js";
import { openLocalWorkspaceEntry } from "./LocalReadOnlyWorkspaceHandle.js";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import { codingToolRegistry, READ_FILE_TOOL_INPUT_SCHEMA } from "../tools/CodingToolRegistry.js";
import type { RuntimeExecutionService } from "../types.js";

import { PLAN_INSPECTION_TOOLS } from "@repo/runtime-kernel/ports";
import { createLocalWorkspaceSearch } from "./LocalWorkspaceSearch.js";
import { formatLocalDirectory } from "./LocalDirectoryOutput.js";

export const LOCAL_READ_ONLY_TOOL_IDS = PLAN_INSPECTION_TOOLS;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

class EntryChangedError extends Error {}

/** Host-only filesystem backend. It has no shell, mutation, provider or lifecycle port. */
export class LocalReadOnlyExecutionService implements RuntimeExecutionService {
  private readonly search = createLocalWorkspaceSearch<LocalDirectoryCursor>();
  private readonly windows = new LinuxReadWindows();

  constructor(
    private readonly options: {
      readonly binding: LocalReadOnlyWorkspaceBinding;
    },
  ) {
    if (process.platform !== "linux") {
      throw new Error(
        "This platform requires the native descriptor-scoped read backend",
      );
    }
  }

  async execute(
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
    options?: Parameters<RuntimeExecutionService["execute"]>[3],
  ): Promise<unknown> {
    try {
      return await this.executeRead(plugin, action, payload, options);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const changed = action === "read_file" && error instanceof EntryChangedError;
      if (changed || code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
        await this.options.binding.assertCurrent();
        this.options.binding.signal.throwIfAborted();
        options?.signal?.throwIfAborted();
        if (changed || (action === "read_file" && payload.continuation && code !== "ELOOP"))
          return restartFileRead();
        const runtimeFailure = toPublicProtocolError({
          code: code === "ELOOP" ? "path_denied" : "file_not_found",
        });
        return { output: runtimeFailure.message, metadata: { success: false, runtimeFailure } };
      }
      if (typeof code === "string" && code.startsWith("E")) {
        throw new Error("Workspace read could not be completed safely");
      }
      throw error;
    }
  }

  private async executeRead(
    plugin: string,
    action: string,
    payload: Record<string, unknown>,
    options?: Parameters<RuntimeExecutionService["execute"]>[3],
  ): Promise<unknown> {
    const binding = this.options.binding;
    const assertActive = () => {
      options?.signal?.throwIfAborted();
      binding.signal.throwIfAborted();
    };
    assertActive();
    const definition = LOCAL_READ_ONLY_TOOL_IDS.map((id) =>
      codingToolRegistry.getDefinition(id),
    ).find(
      (tool) => tool?.route?.plugin === plugin && tool.route.action === action,
    );
    if (!definition || definition.sandboxClass !== "read") {
      throw new Error("Local read-only execution denies this tool route");
    }
    const scope = options?.scope;
    if (!scope)
      throw new Error("Local execution requires a canonical workspace scope");
    await binding.assertCurrent();
    assertActive();
    const granted = binding.filesystemRoot;
    const root = await realpath(granted);
    if (
      binding.workspace.workspaceId !== scope.workspaceId ||
      root !== granted ||
      resolve(scope.root) !== root
    ) {
      throw new Error("Execution scope does not match the granted workspace");
    }
    if (definition.id === "read_file") {
      const request = READ_FILE_TOOL_INPUT_SCHEMA.parse(payload);
      const result = await this.open(request.path, root, "file", assertActive, ({ handle }, validate, size) =>
        this.windows.read(handle, size, request, scope, binding, validate, assertActive));
      await binding.assertCurrent();
      assertActive();
      return result;
    }
    const parsed = definition.inputSchema.parse(payload) as Record<string, unknown>;
    const list = (path: string, cursor?: LocalDirectoryCursor) =>
      this.open(path, root, "directory", assertActive, (entry, validateAfterOperation) =>
        readLocalDirectory({
          path: relative(root, resolve(root, path)) || ".",
          operation: definition.id === "list_files" ? "list" : "search",
          cursor,
          handle: entry.handle,
          descriptorPath: entry.descriptorPath,
          assertActive,
          validateAfterOperation,
        }));
    const readBytes = (path: string) =>
      this.open(path, root, "file", assertActive, async ({ handle }, validateAfterOperation, size) => {
        // Fixed buffer also bounds a file growing after stat; never read an unbounded file.
        const buffer = Buffer.alloc(size + 1);
        let length = 0;
        while (length < buffer.length) {
          assertActive();
          const read = await handle.read(
            buffer,
            length,
            buffer.length - length,
            length,
          );
          if (!read.bytesRead) break;
          length += read.bytesRead;
        }
        if (length > size) throw new Error("File exceeded the read limit");
        await validateAfterOperation();
        return buffer.subarray(0, length);
      });
    if (definition.id === "grep" || definition.id === "glob") {
      const result = await this.search(definition.id, payload, list, async (path) => {
        const bytes = await readBytes(path);
        return isUtf8(bytes) ? bytes.toString("utf8") : { skippedBytes: bytes.length };
      });
      await binding.assertCurrent();
      assertActive();
      return result;
    }
    const path =
      typeof parsed.path === "string" && parsed.path ? parsed.path : ".";
    if (definition.id !== "list_files")
      throw new Error("Local read-only execution denies this tool route");
    return formatLocalDirectory(await list(path));
  }

  private async open<T>(
    path: string,
    root: string,
    kind: "file" | "directory",
    assertActive: () => void,
    operation: (
      entry: Awaited<ReturnType<typeof openLocalWorkspaceEntry>>,
      validate: () => Promise<void>,
      size: number,
    ) => Promise<T>,
  ) {
    const binding = this.options.binding;
    assertActive();
    await binding.assertCurrent();
    assertActive();
    if (/[\r\n\0]/.test(path))
      throw new Error("Control characters are not allowed in workspace paths");
    const absolute = resolve(root, path);
    const local = relative(root, absolute);
    if (isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`)) {
      throw new Error("Workspace path escapes the granted root");
    }
    if (local.split(sep).some(isReservedNativeWorkspacePath))
      throw new Error("Reserved workspace directories are unavailable");
    // Do not follow symlinks, including aliases that point back inside the grant.
    let component = root;
    for (const part of local.split(sep).filter(Boolean)) {
      component = resolve(component, part);
      if ((await lstat(component)).isSymbolicLink()) {
        throw new Error(
          "Local read-only execution does not follow symbolic links",
        );
      }
    }
    if ((await realpath(absolute)) !== absolute)
      throw new Error("Workspace path changed during resolution");
    const initial = await lstat(absolute);
    const validateAfterOperation = async () => {
      assertActive();
      await binding.assertCurrent();
      assertActive();
      if (binding.filesystemRoot !== root)
        throw new Error("Workspace grant changed during execution");
      const current = await lstat(absolute);
      if (
        (await realpath(absolute)) !== absolute ||
        current.isSymbolicLink() ||
        current.dev !== initial.dev ||
        current.ino !== initial.ino
      ) {
        throw new EntryChangedError("Workspace path changed during execution");
      }
    };
    assertActive();
    const entry = await openLocalWorkspaceEntry(
      root,
      local,
      kind,
    );
    const handle = entry.handle;
    try {
      const stat = await handle.stat();
      if (stat.dev !== initial.dev || stat.ino !== initial.ino) {
        throw new EntryChangedError("Workspace file changed during open");
      }
      if (kind === "file" && (!stat.isFile() || stat.size > MAX_FILE_BYTES)) {
        throw new Error("Read requires a regular text file of at most 4 MiB");
      }
      return await operation(entry, validateAfterOperation, stat.size);
    } finally {
      await entry.close();
    }
  }
}
