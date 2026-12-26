import { prepareChildReader } from "./LocalChildReader.js";
import { isLocalChildTool } from "./LocalChildTools.js";
import { createLocalWorkspaceSearch } from "./LocalWorkspaceSearch.js";
import type { RuntimeExecutionService } from "../types.js";
import {
  codingToolRegistry,
  READ_FILE_TOOL_INPUT_SCHEMA,
  MAX_TOOL_READ_LINES,
  LIST_FILES_TOOL_INPUT_SCHEMA,
} from "../tools/CodingToolRegistry.js";
import type { LocalReadOnlyWorkspaceBinding } from "./LocalReadOnlyWorkspaceBinding.js";
import type { LocalTurnAttemptIdentity } from "./LocalReadOnlyTurnExecutor.js";
import { formatLocalReadFile } from "./LocalReadFileOutput.js";
import { LOCAL_READ_ONLY_TOOL_IDS } from "./LocalReadOnlyExecutionService.js";
import {
  formatLocalDirectory,
  LOCAL_DIRECTORY_ENTRY_LIMIT,
} from "./LocalDirectoryOutput.js";
import { NativeFilesystemError, NativeFileNotFoundError, type NativeFilesystemBridge } from "./NativeFilesystemBridge.js";
import { toPublicProtocolError } from "@repo/platform-protocol";

/** Read-only adapter for NativeFilesystemBridge bound to the host's held root FD.
 * The host supplies the real bound method; this adapter has no file-opening,
 * helper-path, LCFM framing or mutation authority.
 */
export function createNativeReadExecutionService(options: {
  readonly attempt: LocalTurnAttemptIdentity;
  readonly binding: LocalReadOnlyWorkspaceBinding;
  readonly readFile: (input: {
    readonly path: string;
    readonly signal: AbortSignal;
  }) => Promise<{
    path: string;
    content: string;
    bytes: number;
  }>;
  readonly listDirectory: NativeFilesystemBridge["listDirectory"];
} & (
  | { readonly childInspection: true }
  | { readonly childInspection?: false; readonly readWindow: NativeFilesystemBridge["readWindow"] }
)): RuntimeExecutionService {
  const searchLocalWorkspace = createLocalWorkspaceSearch();
  const attempt = { ...options.attempt };
  const binding = options.binding;
  const readFile = options.readFile;
  const listDirectory = options.listDirectory;
  if (!options.childInspection) prepareChildReader({ attempt, binding, reader: { readFile, listDirectory } });
  return {
    async execute(plugin, action, payload, execution) {
      const route = LOCAL_READ_ONLY_TOOL_IDS.map((id) =>
        codingToolRegistry.getDefinition(id),
      ).find(
        (tool) => tool?.route.plugin === plugin && tool.route.action === action,
      );
      if (
        !route ||
        (options.childInspection && !isLocalChildTool(route.id)) ||
        route.sandboxClass !== "read" ||
        route.route.plugin !== plugin ||
        route.route.action !== action
      ) {
        throw new Error("Native read-only execution denies this tool route");
      }
      const scope = execution?.scope;
      if (
        !scope ||
        scope.workspaceId !== attempt.workspaceId ||
        scope.threadId !== attempt.threadId ||
        scope.runId !== attempt.runId ||
        scope.turnId !== attempt.turnId ||
        scope.runAttemptId !== attempt.runAttemptId ||
        binding.workspace.workspaceId !== attempt.workspaceId ||
        scope.root !== binding.filesystemRoot
      ) {
        throw new Error("Native read does not match the granted exact attempt");
      }
      const signal = execution.signal
        ? AbortSignal.any([execution.signal, binding.signal])
        : binding.signal;
      signal.throwIfAborted();
      await binding.assertCurrent();
      signal.throwIfAborted();
      const check = async (path: string) => {
        if (/[\r\n\0]/.test(path)) throw new Error("Invalid workspace path");
        signal.throwIfAborted();
        await binding.assertCurrent();
        signal.throwIfAborted();
      };
      const list = async (path: string, cursor?: string) => {
        await check(path);
        const page = await listDirectory({
          path,
          limit: LOCAL_DIRECTORY_ENTRY_LIMIT,
          cursor,
          signal,
        });
        await binding.assertCurrent();
        signal.throwIfAborted();
        if (
          page.path !== path ||
          typeof page.truncated !== "boolean" ||
          (page.truncated
            ? typeof page.nextCursor !== "string" || !page.nextCursor
            : page.nextCursor !== null)
        )
          throw new Error(
            "Native directory returned an invalid bounded receipt",
          );
        return page;
      };
      const read = async (path: string) => {
        await check(path);
        // readFile is the actual bridge R operation, which resolves only after child and pipe closure.
        const result = await readFile({ path, signal });
        await binding.assertCurrent();
        signal.throwIfAborted();
        if (
          result.path !== path ||
          !Number.isSafeInteger(result.bytes) ||
          result.bytes < 0 ||
          result.bytes > 4 * 1024 * 1024 ||
          Buffer.byteLength(result.content, "utf8") !== result.bytes
        ) {
          throw new Error("Native read returned an invalid bounded receipt");
        }
        return result.content;
      };
      try {
        if (route.id === "glob" || route.id === "grep") {
          const result = await searchLocalWorkspace(route.id, payload, list, read);
          // Even a partial search must finish under the original grant.
          await binding.assertCurrent();
          signal.throwIfAborted();
          return result;
        }
        if (route.id === "list_files")
          return formatLocalDirectory(
            await list(LIST_FILES_TOOL_INPUT_SCHEMA.parse(payload).path || "."),
          );
        const input = READ_FILE_TOOL_INPUT_SCHEMA.parse(payload);
        if (options.childInspection) {
          // The child reader screens the entire bounded file before any offset
          // or column is applied. Format those exact bytes without reopening.
          const content = await read(input.path);
          return formatLocalReadFile({ ...input, content }, "child");
        }
        await check(input.path);
        const window = await options.readWindow({
          path: input.path,
          signal,
          offset: input.offset ?? 0,
          limit: input.limit ?? MAX_TOOL_READ_LINES,
          byteColumn: input.byteColumn ?? 0,
        });
        await binding.assertCurrent();
        signal.throwIfAborted();
        return formatLocalReadFile({ ...input, ...window });
      } catch (error) {
        // A closed read can reject a missing parent, symlink or unsupported target.
        // Never report an inaccessible path as proof that it does not exist.
        if (!(error instanceof NativeFilesystemError) || error.code !== 5) throw error;
        await binding.assertCurrent();
        signal.throwIfAborted();
        const runtimeFailure = toPublicProtocolError({
          code: error instanceof NativeFileNotFoundError ? "file_not_found" : "path_denied",
        });
        return { output: runtimeFailure.message, metadata: { success: false, runtimeFailure } };
      }
    },
  };
}
