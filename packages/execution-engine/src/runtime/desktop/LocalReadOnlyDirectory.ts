import type { BigIntStats } from "node:fs";
import { lstat, opendir, type FileHandle } from "node:fs/promises";
import {
  isReservedNativeWorkspacePath,
  type NativeDirectoryEntry,
} from "./NativeFilesystemBridge.js";
import { LOCAL_DIRECTORY_ENTRY_LIMIT } from "./LocalDirectoryOutput.js";

// Node supports buffer-encoded directory names, but the installed Node typings
// omit that overload. Describe only the runtime methods consumed here; the
// Buffer check below still rejects any unexpected filename representation.
const openBufferDirectory = opendir as unknown as (
  path: string,
  options: { readonly encoding: "buffer"; readonly bufferSize: number },
) => Promise<{
  read(): Promise<{ readonly name: Buffer } | null>;
  close(): Promise<void>;
}>;

export class StaleDirectoryPageError extends Error {}

export interface LocalDirectoryCursor {
  readonly path: string;
  readonly version: string;
  readonly names: readonly string[];
  readonly offset: number;
  readonly truncated: boolean;
  readonly reservedPathsOmitted: boolean;
}

interface DirectoryInput {
  readonly operation: "list" | "search";
  readonly cursor?: LocalDirectoryCursor;
  readonly path: string;
  readonly handle: FileHandle;
  readonly descriptorPath: string;
  readonly assertActive: () => void;
  readonly validateAfterOperation: () => Promise<void>;
}

async function collectNames(input: DirectoryInput, version: string): Promise<LocalDirectoryCursor> {
  const directory = await openBufferDirectory(input.descriptorPath, {
    encoding: "buffer",
    bufferSize: 16,
  });
  try {
    const names: string[] = [];
    let scanned = 0;
    let truncated = false;
    let reservedPathsOmitted = false;
    for (;;) {
      input.assertActive();
      // Bound scans as well as returned entries, including reserved namespaces.
      if (scanned === 1_000) {
        truncated = true;
        break;
      }
      const child = await directory.read();
      input.assertActive();
      if (!child) break;
      scanned += 1;
      const rawName: unknown = child.name;
      if (!Buffer.isBuffer(rawName))
        throw new Error("Directory filename encoding is unavailable");
      const name = rawName.toString("utf8");
      if (
        !Buffer.from(name, "utf8").equals(rawName) ||
        !name ||
        /[/\\\0]/.test(name) ||
        name === "." ||
        name === ".."
      )
        throw new Error("Directory contains an unsupported filename");
      if (isReservedNativeWorkspacePath(name)) {
        reservedPathsOmitted = true;
        continue;
      }
      if (input.operation === "list" && names.length === LOCAL_DIRECTORY_ENTRY_LIMIT) {
        truncated = true;
        break;
      }
      names.push(name);
    }
    if (input.operation === "search")
      names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    return { path: input.path, version, names, offset: 0, truncated, reservedPathsOmitted };
  } finally {
    await directory.close();
  }
}

function directoryVersion(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(":");
}

/** Keep only bounded names in search progress. Revalidate the held directory on every page. */
export async function readLocalDirectory(input: DirectoryInput) {
  input.assertActive();
  const before = await input.handle.stat({ bigint: true });
  if (!before.isDirectory())
    throw new Error("Listing requires a workspace directory");
  const version = directoryVersion(before);
  const page = input.cursor ?? await collectNames(input, version);
  if (page.path !== input.path || page.version !== version) {
    await input.validateAfterOperation();
    input.assertActive();
    throw new StaleDirectoryPageError("Directory changed before continuation");
  }

  const entries: NativeDirectoryEntry[] = [];
  const end = page.offset + LOCAL_DIRECTORY_ENTRY_LIMIT;
  for (const name of page.names.slice(page.offset, end)) {
    input.assertActive();
    const path = input.path === "." ? name : `${input.path}/${name}`;
    if (Buffer.byteLength(path, "utf8") > 500)
      throw new Error("Directory entry exceeds the supported path bound");
    // lstat the held directory's child itself; symlinks are described, never followed.
    const stat = await lstat(`${input.descriptorPath}/${name}`);
    input.assertActive();
    if (!Number.isSafeInteger(stat.size) || stat.size < 0)
      throw new Error("Directory entry exceeds the supported size bound");
    entries.push({
      name,
      path,
      bytes: stat.size,
      mode: stat.mode & 0o7777,
      kind: stat.isSymbolicLink()
        ? "symlink"
        : stat.isFile()
          ? "file"
          : stat.isDirectory()
            ? "directory"
            : "other",
    });
  }
  await input.validateAfterOperation();
  const after = await input.handle.stat({ bigint: true });
  input.assertActive();
  if (directoryVersion(after) !== version) {
    if (input.cursor)
      throw new StaleDirectoryPageError("Directory changed during continuation");
    throw new Error("Directory changed during listing; request a fresh listing");
  }
  const nextCursor = end < page.names.length ? { ...page, offset: end } : null;
  return {
    path: input.path,
    entries,
    truncated: Boolean(nextCursor) || page.truncated,
    reservedPathsOmitted: page.reservedPathsOmitted,
    currentCursor: page,
    nextCursor,
  };
}
