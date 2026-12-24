import {
  parseNativeGitMetadataIdentity,
  type NativeFilesystemBridge,
  type NativeFilesystemExecution,
  type NativeGitMetadataLayout,
} from "@legioncode/execution-engine/runtime/desktop/NativeFilesystemBridge";
import { realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";

/** Only for associating a newly consented grant with saved history at the same
 * canonical path. Never use this to authorize reads or execution. macOS can
 * renumber st_dev on remount. Every pinned inode and birth timestamp must
 * still match, and all pins must belong to a single device in each receipt. */
export function isRemountedGitIdentity(previous: string, selected: string): boolean {
  if (process.platform !== "darwin") return false;
  const before = parseNativeGitMetadataIdentity(previous).split(":");
  const after = parseNativeGitMetadataIdentity(selected).split(":");
  if (before[0] !== after[0] || before[1] === after[1]) return false;
  for (let device = 1; device < before.length; device += 4) {
    if (before[device] !== before[1] || after[device] !== after[1] ||
        before[device + 1] === "0" || before[device + 2] === "0" ||
        before[device + 1] !== after[device + 1] ||
        before[device + 2] !== after[device + 2] ||
        before[device + 3] !== after[device + 3]) return false;
  }
  return true;
}

/** One private host owner for Git metadata discovery and protected-path checks.
 * The native helper resolves Git records; ordinary file-tool guards are unchanged.
 * Pre/post identity checks implement the approved cooperative namespace contract,
 * not an atomic pin for stock Git's later pathname opens.
 */
export class LocalWorkspaceMetadataResolver {
  private readonly protectedHostRoots: readonly string[];

  constructor(
    private readonly options: {
      readonly protectedHostRoots: readonly string[];
      readonly reservedStorageRoots?: readonly string[];
      readonly createInspector?: (
        rootDirectory: FileHandle,
        observeExecution: (execution: NativeFilesystemExecution) => void,
      ) => Pick<NativeFilesystemBridge, "inspectGitMetadataLayout"> & Partial<Pick<NativeFilesystemBridge, "hasGitMetadataEntry">>;
    },
  ) {
    this.protectedHostRoots = Object.freeze([...options.protectedHostRoots]);
  }

  async isFilesystemOnly(input: {
    readonly rootDirectory: FileHandle;
    readonly signal: AbortSignal;
    readonly observeExecution: (execution: NativeFilesystemExecution) => void;
  }): Promise<boolean> {
    input.signal.throwIfAborted();
    const inspector = this.options.createInspector?.(input.rootDirectory, input.observeExecution);
    if (!inspector?.hasGitMetadataEntry) return false;
    const present = await inspector.hasGitMetadataEntry({ signal: input.signal });
    input.signal.throwIfAborted();
    if (typeof present !== "boolean") throw new Error("Invalid Git entry receipt");
    return !present;
  }

  async inspect(input: {
    readonly rootDirectory: FileHandle;
    readonly signal: AbortSignal;
    readonly observeExecution: (execution: NativeFilesystemExecution) => void;
    readonly purpose?: "association" | "mutation";
  }): Promise<NativeGitMetadataLayout> {
    input.signal.throwIfAborted();
    const inspector = this.options.createInspector?.(
      input.rootDirectory,
      input.observeExecution,
    );
    if (!inspector)
      throw new Error(
        "Canonical native Git metadata inspection is unavailable",
      );
    const layout = await inspector.inspectGitMetadataLayout({
      signal: input.signal,
      purpose: input.purpose,
    });
    parseNativeGitMetadataIdentity(layout.identity);
    if (input.purpose === "mutation" && !layout.storage)
      throw new Error("Validated writable Git storage is unavailable");
    const storage = layout.storage;
    for (const path of [
      layout.gitDirectory,
      layout.commonDirectory,
      layout.backlinkPath,
      ...(storage
        ? [
            storage.objectsDirectory,
            storage.packDirectory,
            storage.infoDirectory,
            storage.refsDirectory,
            storage.commonLogsDirectory,
            storage.worktreeLogsDirectory,
            storage.repositoryInfoDirectory,
          ]
        : []),
    ]) {
      if (path !== null) await this.assertOutsideProtectedRoots(path);
    }
    input.signal.throwIfAborted();
    return layout;
  }

  async assertOutsideProtectedRoots(path: string): Promise<void> {
    if (!isAbsolute(path) || /[\0\r\n]/u.test(path))
      throw new Error("Workspace metadata path is invalid");
    // Output directories are canonical and symlink-free at publication. Reserve
    // their names even when an optional drive is offline or a folder was removed.
    for (const root of this.options.reservedStorageRoots ?? []) {
      if (path === root || path.startsWith(root + sep) || root.startsWith(path + sep))
        throw new Error("Workspace overlaps private LegionCode storage");
    }
    for (const configuredRoot of this.protectedHostRoots) {
      if (!isAbsolute(configuredRoot) || configuredRoot.includes("\0"))
        throw new Error("Protected host root configuration is invalid");
      // Refresh trusted host locations on every inspection, including settlement.
      const protectedRoot = await realpath(configuredRoot);
      const contains = (parent: string, child: string) => {
        const path = relative(parent, child);
        return (
          path === "" ||
          (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
        );
      };
      if (contains(path, protectedRoot) || contains(protectedRoot, path))
        throw new Error(
          "Workspace overlaps protected host storage or application files",
        );
    }
  }
}
