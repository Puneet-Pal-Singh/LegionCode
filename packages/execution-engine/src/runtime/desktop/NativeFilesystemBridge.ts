import { spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import { lstat, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  openNativePrivateFileTransaction,
  validatePrivateDirectoryPath,
  type NativePrivateFileTransaction,
} from "./NativePrivateFileTransaction.js";
import type { SingleExecutableProcessInput } from "./SingleExecutableProcess.js";
export type { NativePrivateFileTransaction } from "./NativePrivateFileTransaction.js";

type CommonGitFence = NonNullable<SingleExecutableProcessInput["commonGitFence"]> & Readonly<{
  assertActiveAdmission(): void;
  assertSettlementAdmission(): void;
}>;

/** Physical closure of this trusted helper, which never forks or execs. */
export interface NativeFilesystemExecution {
  readonly closed: Promise<void>;
  readonly quiescent: boolean;
  /** M only. Normal helper completion through its staged-edit cleanup epilogue.
   * This does not establish whether the requested write committed. */
  readonly mutationCleanup?: Promise<boolean>;
}

/** Opaque physical identity; persist the string, parse before trusted comparison. */
export type NativeGitMetadataIdentity = string;
export function parseNativeGitMetadataIdentity(
  value: unknown,
): NativeGitMetadataIdentity {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !/^(?:gitdir-v1(?::[0-9a-f]{1,16}){8}|gitdir-v2(?::[0-9a-f]{1,16}){16})$/u.test(
      value,
    )
  )
    throw new NativeFilesystemError(1, "Invalid native Git metadata identity");
  return value;
}

/** Private host metadata; never a public grant, renderer path or mutation capability. */
export interface NativeGitMetadataLayout {
  readonly kind: "ordinary" | "linked";
  readonly gitDirectory: string;
  readonly commonDirectory: string;
  readonly backlinkPath: string | null;
  readonly identity: NativeGitMetadataIdentity;
  /** Present only after bounded mutation-storage validation; not a capability. */
  readonly storage?: NativeGitMetadataStorage;
}
export interface NativeGitMetadataStorage {
  readonly objectsDirectory: string;
  readonly packDirectory: string;
  readonly infoDirectory: string;
  readonly refsDirectory: string;
  readonly commonLogsDirectory: string;
  readonly worktreeLogsDirectory: string;
  readonly repositoryInfoDirectory: string;
  readonly alternates: "absent_or_empty";
  readonly grafts: "absent_or_empty";
  readonly identity: string;
}
function parseGitStorageIdentity(value: string): string {
  if (
    value.length > 512 ||
    !/^gitstorage-v1(?::[0-9a-f]{1,16}){20}$/u.test(value)
  )
    throw new NativeFilesystemError(1, "Invalid Git storage identity");
  return value;
}

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_DIRECTORY_BYTES = 64 * 1024;
const MAX_DIRECTORY_ENTRIES = 200;
const MAX_CURSOR_CHARS = 16 * 1024;

export interface NativeDirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "directory" | "symlink" | "other";
  /** The listed object's own stat size, never a symlink target or recursive size. */
  readonly bytes: number;
  readonly mode: number;
  /** Visible user entry in a pre-existing reserved path namespace; not openable. */
  readonly unavailableReason?: "reserved_path";
}
export interface NativeDirectoryPage {
  readonly path: string;
  readonly entries: readonly NativeDirectoryEntry[];
  readonly truncated: boolean;
  readonly nextCursor: string | null;
}
interface DirectoryCursor {
  v: 1;
  path: string;
  version: string;
  after: string;
}

export class NativeFilesystemError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export class NativeFileNotFoundError extends NativeFilesystemError {
  constructor() {
    super(5, "Workspace file does not exist");
  }
}

/** Private LCFM/1 bridge. Trusted composition supplies the executable and root FD.
 * No shell, provider secrets, lifecycle writes or path-magic fallback. Every
 * operation awaits actual child/pipe closure, including native cleanup.
 */
export class NativeFilesystemBridge {
  constructor(
    private readonly options: {
      readonly helperPath: string;
      readonly rootDirectory: FileHandle;
      /** Borrowed canonical writer lease; never acquired, unlocked or closed here. */
      readonly writerLease?: { readonly fd: number };
      /** M awaits the original writer's tracking acknowledgement, if supplied. */
      readonly observeExecution?: (
        execution: NativeFilesystemExecution,
      ) => void | Promise<void>;
    },
  ) {}

  /** Legacy ordinary-only identity. Linked callers require the protected G resolver. */
  async inspectGitMetadataIdentity(input: {
    readonly signal: AbortSignal;
  }): Promise<NativeGitMetadataIdentity> {
    return this.withHelper(
      "I",
      { path: ".git", signal: input.signal },
      async (reader) => {
        await reader.tag(74);
        const bytes = await reader.read(await reader.length(512));
        if (bytes.some((value) => value > 127))
          throw new NativeFilesystemError(
            1,
            "Invalid native metadata identity encoding",
          );
        input.signal.throwIfAborted();
        return parseNativeGitMetadataIdentity(bytes.toString("ascii"));
      },
    );
  }

  async hasGitMetadataEntry(input: {
    readonly signal: AbortSignal;
  }): Promise<boolean> {
    return this.withHelper("K", { path: ".", signal: input.signal }, async (reader, stdin) => {
      stdin.end();
      await reader.tag(75);
      const present = (await reader.read(1))[0];
      if (present !== 0 && present !== 1)
        throw new NativeFilesystemError(1, "Invalid Git entry receipt");
      await reader.end();
      input.signal.throwIfAborted();
      return present === 1;
    });
  }

  async inspectGitMetadataLayout(input: {
    readonly signal: AbortSignal;
    readonly purpose?: "association" | "mutation";
  }): Promise<NativeGitMetadataLayout> {
    return this.withHelper(
      "G",
      {
        path: input.purpose === "mutation" ? ".git/mutation" : ".git",
        signal: input.signal,
      },
      async (reader) => {
        await reader.tag(71);
        const linked = (await reader.read(1))[0];
        if (linked !== 0 && linked !== 1)
          throw new NativeFilesystemError(
            1,
            "Invalid Git metadata layout kind",
          );
        const paths: string[] = [];
        for (let index = 0; index < 3; index++) {
          const path = decode(await reader.read(await reader.length(500)));
          if (
            (index < 2 || linked === 1) &&
            (!isAbsolute(path) || /[\0\r\n]/u.test(path))
          )
            throw new NativeFilesystemError(
              1,
              "Invalid Git metadata layout path",
            );
          paths.push(path);
        }
        const identity = parseNativeGitMetadataIdentity(
          decode(await reader.read(await reader.length(512))),
        );
        if (
          (linked === 1) !== identity.startsWith("gitdir-v2:") ||
          (linked === 0 && (paths[0] !== paths[1] || paths[2] !== ""))
        )
          throw new NativeFilesystemError(
            1,
            "Inconsistent Git metadata layout receipt",
          );
        const hasStorage = (await reader.read(1))[0];
        if (hasStorage !== (input.purpose === "mutation" ? 1 : 0))
          throw new NativeFilesystemError(
            1,
            "Invalid Git storage receipt kind",
          );
        let storage: NativeGitMetadataStorage | undefined;
        if (hasStorage) {
          const locations: string[] = [];
          for (let index = 0; index < 7; index++) {
            const path = decode(await reader.read(await reader.length(500)));
            if (!isAbsolute(path) || /[\0\r\n]/u.test(path))
              throw new NativeFilesystemError(1, "Invalid Git storage path");
            locations.push(path);
          }
          const expected = [
            "objects",
            "objects/pack",
            "objects/info",
            "refs",
            "logs",
          ]
            .map((leaf) => `${paths[1]}/${leaf}`)
            .concat(`${paths[0]}/logs`, `${paths[1]}/info`);
          if (locations.some((path, index) => path !== expected[index]))
            throw new NativeFilesystemError(
              1,
              "Inconsistent Git storage path receipt",
            );
          storage = Object.freeze({
            objectsDirectory: locations[0]!,
            packDirectory: locations[1]!,
            infoDirectory: locations[2]!,
            refsDirectory: locations[3]!,
            commonLogsDirectory: locations[4]!,
            worktreeLogsDirectory: locations[5]!,
            repositoryInfoDirectory: locations[6]!,
            alternates: "absent_or_empty",
            grafts: "absent_or_empty",
            identity: parseGitStorageIdentity(
              decode(await reader.read(await reader.length(512))),
            ),
          });
        }
        input.signal.throwIfAborted();
        return Object.freeze({
          kind: linked ? "linked" : "ordinary",
          gitDirectory: paths[0]!,
          commonDirectory: paths[1]!,
          backlinkPath: linked ? paths[2]! : null,
          identity,
          ...(storage ? { storage } : {}),
        });
      },
    );
  }

  /** Reuse a read-only helper for a bounded page of individually authorized sources.
   * Send one path per response to keep pipe buffering independent of batch size. */
  async readSourceBatch(paths: readonly string[], signal: AbortSignal) {
    const batch = [...paths];
    if (!batch.length || batch.length > 32) throw new NativeFilesystemError(1, "Invalid source batch size");
    for (const path of batch) validateLocalFilesystemPath(path, false);
    return this.withHelper("B", { path: batch[0]!, signal }, async (reader, stdin) => {
      const files = new Map<string, Buffer>();
      for (const [index, path] of batch.entries()) {
        signal.throwIfAborted();
        if (index) {
          const encoded = Buffer.from(path, "utf8");
          await send(stdin, Buffer.concat([u32(encoded.length), encoded]));
        }
        const file = await inspect(reader);
        if (file.exists) files.set(path, file.bytes);
      }
      await send(stdin, u32(0));
      return files;
    });
  }

  async readBytes(input: {
    readonly path: string;
    readonly signal: AbortSignal;
  }): Promise<{ path: string; content: Uint8Array; bytes: number }> {
    const original = await this.withHelper("R", input, inspect);
    input.signal.throwIfAborted();
    if (!original.exists) throw new NativeFileNotFoundError();
    return {
      path: input.path,
      content: original.bytes,
      bytes: original.bytes.length,
    };
  }

  async readFile(input: {
    readonly path: string;
    readonly signal: AbortSignal;
  }): Promise<{ path: string; content: string; bytes: number }> {
    const result = await this.readBytes(input);
    return { ...result, content: decode(result.content) };
  }

  async readWindow(input: {
    readonly path: string;
    readonly signal: AbortSignal;
    readonly offset: number;
    readonly limit: number;
    readonly byteColumn: number;
  }) {
    const { offset, limit, byteColumn } = input;
    if (![offset, byteColumn, limit].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_FILE_BYTES) ||
        limit === 0 || limit > 1000) throw new Error("Invalid native read window");
    const result = await this.withHelper("W", input, async (reader, stdin) => {
      await send(stdin, Buffer.concat([u32(offset), u32(limit), u32(byteColumn)]));
      await reader.tag(87);
      const exists = (await reader.read(1))[0];
      const totalLines = await reader.length(MAX_FILE_BYTES);
      const partial = (await reader.read(1))[0];
      const content = decode(await reader.read(await reader.length(16384)));
      await reader.end();
      if ((exists !== 0 && exists !== 1) || (partial !== 0 && partial !== 1) ||
          (!exists && (content || totalLines)) || (partial && !content)) {
        throw new Error("Invalid native read window response");
      }
      return { exists, totalLines, partial: partial === 1, content };
    });
    input.signal.throwIfAborted();
    if (!result.exists) throw new NativeFileNotFoundError();
    return result;
  }

  async listDirectory(input: {
    readonly path: string;
    readonly limit?: number;
    readonly cursor?: string | null;
    readonly signal: AbortSignal;
  }): Promise<NativeDirectoryPage> {
    const limit = input.limit ?? MAX_DIRECTORY_ENTRIES;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MAX_DIRECTORY_ENTRIES
    ) {
      throw new NativeFilesystemError(
        1,
        "Directory limit must be an integer from 1 to 200",
      );
    }
    const cursor = parseDirectoryCursor(input.cursor, input.path);
    return this.withHelper("D", input, async (reader, stdin) => {
      const versionBytes = Buffer.from(cursor?.version ?? "", "ascii");
      const afterBytes = Buffer.from(cursor?.after ?? "", "utf8");
      await send(
        stdin,
        Buffer.concat([
          u32(limit),
          u32(versionBytes.length),
          versionBytes,
          u32(afterBytes.length),
          afterBytes,
        ]),
      );
      await reader.tag(68);
      const truncated = (await reader.read(1))[0];
      if (truncated !== 0 && truncated !== 1)
        throw new Error("Invalid directory truncation flag");
      const versionBuffer = await reader.read(await reader.length(192));
      const version = versionBuffer.toString("utf8");
      if (
        !validDirectoryVersion(version) ||
        Buffer.byteLength(version) !== versionBuffer.length
      )
        throw new Error("Invalid directory version");
      const count = await reader.length(limit);
      const entries: NativeDirectoryEntry[] = [];
      let wireBytes = 10 + versionBuffer.length;
      for (let index = 0; index < count; index++) {
        const kindByte = (await reader.read(1))[0];
        const kind =
          kindByte === 102
            ? "file"
            : kindByte === 100
              ? "directory"
              : kindByte === 108
                ? "symlink"
                : kindByte === 111
                  ? "other"
                  : null;
        if (!kind) throw new Error("Invalid directory entry kind");
        const nameBytes = await reader.read(await reader.length(1024));
        const name = decode(nameBytes);
        if (!validDirectoryName(name))
          throw new NativeFilesystemError(
            5,
            "Directory contains an unsupported filename",
          );
        wireBytes += 17 + nameBytes.length;
        if (wireBytes > MAX_DIRECTORY_BYTES)
          throw new Error("Native directory response exceeded its byte budget");
        const size = (await reader.read(8)).readBigUInt64BE(0);
        if (size > BigInt(Number.MAX_SAFE_INTEGER))
          throw new NativeFilesystemError(
            5,
            "Directory entry size exceeds safe JSON precision",
          );
        const mode = (await reader.read(4)).readUInt32BE(0);
        if (mode > 0o7777) throw new Error("Invalid directory entry mode");
        if (
          entries.length &&
          Buffer.compare(
            Buffer.from(entries[entries.length - 1]!.name),
            nameBytes,
          ) >= 0
        )
          throw new Error("Directory entries are not strictly ordered");
        const path = input.path === "." ? name : `${input.path}/${name}`;
        if (Buffer.byteLength(path, "utf8") > 500)
          throw new NativeFilesystemError(
            5,
            "Directory entry exceeds the 500-byte native path limit",
          );
        entries.push({
          name,
          path,
          kind,
          bytes: Number(size),
          mode,
          ...(reservedComponent(name)
            ? { unavailableReason: "reserved_path" as const }
            : {}),
        });
      }
      input.signal.throwIfAborted();
      return boundedDirectoryPage(
        input.path,
        version,
        entries,
        truncated === 1,
      );
    });
  }

  async mutate(input: {
    readonly path: string;
    readonly prepare: (current: string | null) => string;
    readonly beforeCommit: (signal: AbortSignal) => Promise<void>;
    readonly signal: AbortSignal;
  }): Promise<{ path: string; bytes: number; created: boolean }> {
    return this.withHelper("M", input, async (reader, stdin) => {
      const original = await inspect(reader);
      input.signal.throwIfAborted();
      let prepared: string;
      try {
        prepared = input.prepare(
          original.exists ? decode(original.bytes) : null,
        );
      } catch (error) {
        throw new NativeFilesystemError(
          5,
          error instanceof Error
            ? error.message
            : "Unable to prepare file mutation",
        );
      }
      const next = Buffer.from(prepared, "utf8");
      if (next.byteLength > MAX_FILE_BYTES)
        throw new NativeFilesystemError(
          5,
          "Local mutation exceeds the 4 MiB supported limit",
        );
      await send(
        stdin,
        Buffer.concat([Buffer.from("S"), u32(next.length), next]),
      );
      await reader.tag(83);
      // The helper has only staged bytes. Revalidate runtime authority before commit.
      await awaitAuthorization(
        () => input.beforeCommit(input.signal),
        input.signal,
      );
      input.signal.throwIfAborted();
      await send(stdin, Buffer.from("C"));
      await reader.tag(67);
      return {
        path: input.path,
        bytes: next.length,
        created: !original.exists,
      };
    });
  }

  /** Runtime-private metadata port; ordinary file tools retain their protected paths. */
  async withPrivateFileTransaction<T>(
    input: {
      readonly directory: string;
      readonly file: string;
      readonly expectedIdentity: NativeGitMetadataIdentity;
      readonly expectedLayout: NativeGitMetadataLayout;
      readonly signal: AbortSignal;
      readonly beforePublish: () => Promise<void>;
      /** Exact private borrow from the common Git writer owner. */
      readonly commonGitFence?: CommonGitFence;
    },
    operation: (transaction: NativePrivateFileTransaction) => Promise<T>,
  ): Promise<T> {
    parseNativeGitMetadataIdentity(input.expectedIdentity);
    const storage = input.expectedLayout.storage;
    if (
      !storage ||
      input.expectedLayout.identity !== input.expectedIdentity ||
      !isAbsolute(input.expectedLayout.gitDirectory) ||
      !isAbsolute(input.expectedLayout.commonDirectory) ||
      [
        input.expectedLayout.gitDirectory,
        input.expectedLayout.commonDirectory,
      ].some((path) => Buffer.byteLength(path) > 500 || /[\0\r\n]/u.test(path))
    )
      throw new NativeFilesystemError(
        1,
        "Private transaction requires the verified Git metadata layout",
      );
    const expectedStorageIdentity = parseGitStorageIdentity(storage.identity);
    const outcome = await this.withHelper(
      "T",
      {
        path: input.directory,
        signal: input.signal,
        ...(input.commonGitFence === undefined ? {} : { commonGitFence: input.commonGitFence }),
      },
      async (reader, pipe) => {
        const transaction = await openNativePrivateFileTransaction({
          ...input,
          expectedDirectory: input.expectedLayout.gitDirectory,
          expectedCommonDirectory: input.expectedLayout.commonDirectory,
          expectedStorageIdentity,
          assertActiveAdmission: input.commonGitFence?.assertActiveAdmission,
          assertSettlementAdmission: input.commonGitFence?.assertSettlementAdmission,
          reader,
          pipe,
        });
        try {
          const value = await operation(transaction);
          if (!transaction.finalized)
            throw new NativeFilesystemError(
              3,
              "Private transaction owner did not finalize its session",
            );
          return { ok: true as const, value };
        } catch (error) {
          if (!transaction.finalized) await transaction.quarantine();
          return { ok: false as const, error };
        }
      },
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  private async withHelper<T>(
    operation: "B" | "R" | "W" | "M" | "D" | "T" | "I" | "G" | "K",
    input: { path: string; signal: AbortSignal; commonGitFence?: CommonGitFence },
    run: (reader: FrameReader, stdin: Writable) => Promise<T>,
  ): Promise<T> {
    if (operation === "T") validatePrivateDirectoryPath(input.path);
    else if (operation === "I" || operation === "G") {
      if (
        input.path !== ".git" &&
        !(operation === "G" && input.path === ".git/mutation")
      )
        throw new NativeFilesystemError(
          1,
          "Unsupported metadata identity target",
        );
    } else if (operation === "K") {
      if (input.path !== ".")
        throw new NativeFilesystemError(1, "Git entry inspection requires the workspace root");
    } else validateLocalFilesystemPath(input.path, operation === "D");
    if (
      !isAbsolute(this.options.helperPath) ||
      this.options.helperPath.includes("\0")
    ) {
      throw new NativeFilesystemError(
        5,
        "Native filesystem helper requires a trusted absolute executable path",
      );
    }
    const executable = await lstat(this.options.helperPath);
    if (
      !executable.isFile() ||
      executable.isSymbolicLink() ||
      (executable.mode & 0o022) !== 0
    ) {
      throw new NativeFilesystemError(
        5,
        "Native filesystem helper must be a protected regular executable",
      );
    }
    if (!(await this.options.rootDirectory.stat()).isDirectory()) {
      throw new NativeFilesystemError(
        5,
        "Native filesystem requires the trusted grant root directory FD",
      );
    }
    const leaseFd = this.options.writerLease?.fd;
    if (operation === "M" || operation === "T") {
      if (
        !Number.isSafeInteger(leaseFd) ||
        leaseFd! < 4 ||
        !fstatSync(leaseFd!).isFile()
      ) {
        throw new NativeFilesystemError(
          5,
          "Mutation requires the trusted canonical writer lease descriptor",
        );
      }
    }
    let commonFds: readonly [number, number] | undefined;
    if (input.commonGitFence !== undefined) {
      try {
        const { directoryFd, directoryIdentity, writerLeaseFd: commonLeaseFd } = input.commonGitFence;
        const rootFd = this.options.rootDirectory.fd;
        const descriptors = [rootFd, leaseFd, directoryFd, commonLeaseFd];
        if (operation !== "T" || leaseFd === undefined ||
            !Number.isSafeInteger(directoryFd) || directoryFd < 3 ||
            !Number.isSafeInteger(commonLeaseFd) || commonLeaseFd < 3 ||
            new Set(descriptors).size !== descriptors.length)
          throw new Error("Both independent Git writer-fence descriptor pairs are required");
        const root = fstatSync(rootFd, { bigint: true });
        const rootLease = fstatSync(leaseFd, { bigint: true });
        const common = fstatSync(directoryFd, { bigint: true });
        const commonLease = fstatSync(commonLeaseFd, { bigint: true });
        if (!root.isDirectory() || !common.isDirectory() || !commonLease.isFile() ||
            common.dev !== directoryIdentity.device || common.ino !== directoryIdentity.inode ||
            (directoryIdentity.birthtimeNs !== undefined && common.birthtimeNs !== directoryIdentity.birthtimeNs) ||
            (common.dev === root.dev && common.ino === root.ino) ||
            (commonLease.dev === rootLease.dev && commonLease.ino === rootLease.ino))
          throw new Error("The held common Git directory or fence changed");
        commonFds = [directoryFd, commonLeaseFd];
      } catch {
        throw new NativeFilesystemError(5, "Private transaction requires the original common Git writer fence");
      }
    }
    input.signal.throwIfAborted();
    input.commonGitFence?.assertActiveAdmission();
    const child = spawn(this.options.helperPath, [], {
      // The helper retains the original fence open descriptions through exit.
      stdio:
        operation === "M" || operation === "T"
          ? [
              "pipe",
              "pipe",
              "pipe",
              this.options.rootDirectory.fd,
              "ignore",
              "ignore",
              leaseFd!,
              ...(commonFds ?? []),
            ]
          : ["pipe", "pipe", "pipe", this.options.rootDirectory.fd],
      env: {},
      shell: false,
      windowsHide: true,
    });
    let physicallyClosed = false;
    const closed = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      error?: Error;
    }>((resolve) => {
      let error: Error | undefined;
      child.once("error", (cause) => {
        error = cause;
      });
      child.once("close", (code, signal) => {
        physicallyClosed = true;
        resolve({ code, signal, ...(error ? { error } : {}) });
      });
    });
    // The native epilogue overrides either normal outcome with exit 2 if
    // staged cleanup or descriptor closure could not be confirmed.
    const mutationCleanup = operation === "M"
      ? closed.then(({ code, signal, error }) =>
          !error && signal === null && (code === 0 || code === 1),
        )
      : undefined;
    const execution: NativeFilesystemExecution = {
      closed: closed.then(() => undefined),
      ...(mutationCleanup ? { mutationCleanup } : {}),
      get quiescent() {
        return physicallyClosed;
      },
    };
    let mutationObserved: Promise<boolean> | undefined;
    const closeFailedSetup = async () => {
      // Even failed spawn/channel setup can have an owned child. Observe it
      // before accessing pipes, drain available channels, then await real close.
      for (const stream of child.stdio) {
        stream?.on("error", () => undefined);
        if (stream instanceof Readable) stream.resume();
      }
      if (child.stdin instanceof Writable) child.stdin.end();
      child.kill("SIGTERM");
      await closed;
      if (mutationObserved) await mutationObserved;
    };
    try {
      const observation = this.options.observeExecution?.(execution);
      if (mutationCleanup && observation) {
        mutationObserved = observation.then(() => true, () => false);
      }
    } catch {
      await closeFailedSetup();
      throw new NativeFilesystemError(
        3,
        "Native filesystem lifetime observer failed after spawn",
      );
    }
    const stdin = child.stdin,
      stdout = child.stdout,
      stderr = child.stderr;
    if (
      !(stdin instanceof Writable) ||
      !(stdout instanceof Readable) ||
      !(stderr instanceof Readable)
    ) {
      await closeFailedSetup();
      throw new NativeFilesystemError(
        3,
        "Native filesystem channels were not established",
      );
    }
    const stop = () => {
      child.kill("SIGTERM");
    };
    stdin.on("error", stop);
    stderr.on("error", stop);
    stderr.resume();
    input.signal.addEventListener("abort", stop, { once: true });
    if (input.signal.aborted) stop();
    const reader = new FrameReader(stdout[Symbol.asyncIterator]());
    let completed = false;
    try {
      const path = Buffer.from(input.path, "utf8");
      input.commonGitFence?.assertActiveAdmission();
      await send(
        stdin,
        Buffer.concat([
          // A v1-only helper must refuse the optional authority before writing.
          Buffer.from([76, 67, 70, 77, commonFds ? 2 : 1, operation.charCodeAt(0)]),
          u32(path.length),
          path,
        ]),
      );
      const result = await run(reader, stdin);
      stdin.end();
      const outcome = await closed;
      if (outcome.error || outcome.signal !== null || outcome.code !== 0)
        throw new NativeFilesystemError(
          3,
          "Native filesystem operation did not exit cleanly; mutation capture must settle actual state",
        );
      completed = true;
      return result;
    } catch (error) {
      if (error instanceof NativeFilesystemError) throw error;
      throw new NativeFilesystemError(
        3,
        "Native filesystem transport or authorization failed; mutation capture must settle actual state",
      );
    } finally {
      input.signal.removeEventListener("abort", stop);
      if (!completed) stop();
      stdin.end();
      // A failed callback stops parsing. Close its output pipe so unread error
      // bytes cannot strand close; native SIGPIPE/EPIPE still runs cleanup.
      stdout.destroy();
      // Never fabricate quiescence while a syscall, cleanup or child remains active.
      const outcome = await closed;
      // The original writer applies the cleanup verdict before the worker can
      // settle this tool and the kernel can request a terminal snapshot.
      const observed = mutationObserved ? await mutationObserved : true;
      if (
        !observed ||
        outcome.error ||
        outcome.signal !== null ||
        (outcome.code !== 0 && outcome.code !== 1) ||
        (reader.receivedError && outcome.code !== 1)
      )
        // Unknown physical cleanup must supersede any earlier operation outcome.
        // eslint-disable-next-line no-unsafe-finally
        throw new NativeFilesystemError(
          3,
          "Native filesystem cleanup failed; workspace capture is required",
        );
    }
  }
}

export function validateLocalFilesystemPath(
  path: string,
  allowRoot = false,
): void {
  if (allowRoot && path === ".") return;
  if (
    !path ||
    Buffer.byteLength(path, "utf8") > 500 ||
    path.includes("\0") ||
    path.includes("\\") ||
    path.startsWith("/") ||
    Buffer.from(path, "utf8").toString("utf8") !== path
  ) {
    throw new NativeFilesystemError(
      1,
      "Native filesystem requires a bounded relative UTF-8 workspace path",
    );
  }
  if (
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git" ||
          part.toLowerCase().startsWith(".legioncode-edit-"),
      )
  ) {
    throw new NativeFilesystemError(
      1,
      "Path is outside the supported workspace boundary",
    );
  }
}

async function inspect(
  reader: FrameReader,
): Promise<{ exists: boolean; bytes: Buffer }> {
  await reader.tag(73);
  const exists = (await reader.read(1))[0];
  if (exists !== 0 && exists !== 1)
    throw new Error("Invalid native source state");
  const length = await reader.length(MAX_FILE_BYTES);
  if (!exists && length !== 0) throw new Error("Invalid missing-file frame");
  return { exists: exists === 1, bytes: await reader.read(length) };
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new NativeFilesystemError(
      5,
      "Native filesystem supports UTF-8 text only; use readBytes for binary data",
    );
  }
}

class FrameReader {
  receivedError = false;
  private buffered = Buffer.alloc(0);
  constructor(private readonly source: AsyncIterator<Buffer | string>) {}

  async read(length: number): Promise<Buffer> {
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_FILE_BYTES)
      throw new Error("Invalid native frame length");
    while (this.buffered.length < length) {
      const part = await this.source.next();
      if (part.done)
        throw new Error("Native filesystem helper closed before its receipt");
      const chunk = Buffer.isBuffer(part.value)
        ? part.value
        : Buffer.from(part.value);
      if (this.buffered.length + chunk.length > MAX_FILE_BYTES + 1024)
        throw new Error("Native filesystem helper exceeded protocol bounds");
      this.buffered = Buffer.concat([this.buffered, chunk]);
    }
    const result = this.buffered.subarray(0, length);
    this.buffered = this.buffered.subarray(length);
    return result;
  }

  async length(maximum: number): Promise<number> {
    const value = (await this.read(4)).readUInt32BE(0);
    if (value > maximum)
      throw new Error("Native filesystem frame exceeds its limit");
    return value;
  }

  async end(): Promise<void> {
    if (this.buffered.length !== 0 || !(await this.source.next()).done)
      throw new NativeFilesystemError(1, "Unexpected trailing native filesystem response");
  }

  async tag(expected: number): Promise<void> {
    const tag = (await this.read(1))[0];
    if (tag === 69) {
      const code = (await this.read(1))[0]!;
      if (code < 1 || code > 5) throw new Error("Invalid native error receipt");
      this.receivedError = true;
      const length = await this.length(1024);
      throw new NativeFilesystemError(
        code,
        (await this.read(length)).toString("utf8"),
      );
    }
    if (tag !== expected)
      throw new Error("Native filesystem protocol state mismatch");
  }
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}
function send(pipe: Writable, bytes: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    pipe.write(bytes, (error?: Error | null) =>
      error ? reject(error) : resolve(),
    );
  });
}

function awaitAuthorization(
  check: () => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (outcome: { ok: true } | { ok: false; error: unknown }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (outcome.ok) resolve();
      else reject(outcome.error);
    };
    const abort = () =>
      finish({
        ok: false,
        error: new NativeFilesystemError(
          4,
          "Native commit authorization was cancelled",
        ),
      });
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error: new NativeFilesystemError(
            3,
            "Native commit authorization timed out",
          ),
        }),
      10_000,
    );
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return check();
      })
      .then(
        () => finish({ ok: true }),
        (error: unknown) => finish({ ok: false, error }),
      );
    if (signal.aborted) abort();
  });
}

function validDirectoryVersion(version: string): boolean {
  return (
    Buffer.byteLength(version, "utf8") <= 192 &&
    /^[0-9a-f]+:[0-9a-f]+:-?\d+:\d+:-?\d+:\d+$/.test(version)
  );
}
function validDirectoryName(name: string): boolean {
  return (
    !!name &&
    Buffer.byteLength(name, "utf8") <= 1024 &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0") &&
    name.toLowerCase() !== ".git" &&
    !/^\.legioncode-edit-[0-9a-f]{32}\.tmp$/i.test(name) &&
    Buffer.from(name, "utf8").toString("utf8") === name
  );
}
function parseDirectoryCursor(
  raw: string | null | undefined,
  path: string,
): DirectoryCursor | null {
  if (raw === null || raw === undefined) return null;
  try {
    if (typeof raw !== "string" || !raw || raw.length > MAX_CURSOR_CHARS)
      throw new Error();
    const bytes = Buffer.from(raw, "base64url");
    if (bytes.toString("base64url") !== raw) throw new Error();
    const value: unknown = JSON.parse(decode(bytes));
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "after,path,v,version"
    )
      throw new Error();
    const candidate = value as Record<string, unknown>;
    if (
      candidate.v !== 1 ||
      candidate.path !== path ||
      typeof candidate.version !== "string" ||
      !validDirectoryVersion(candidate.version) ||
      typeof candidate.after !== "string" ||
      !validDirectoryName(candidate.after)
    )
      throw new Error();
    return { v: 1, path, version: candidate.version, after: candidate.after };
  } catch {
    throw new NativeFilesystemError(
      1,
      "Invalid directory cursor for this path",
    );
  }
}
function boundedDirectoryPage(
  path: string,
  version: string,
  source: NativeDirectoryEntry[],
  nativeTruncated: boolean,
): NativeDirectoryPage {
  const entries = [...source];
  for (;;) {
    const truncated = nativeTruncated || entries.length < source.length;
    if (truncated && !entries.length)
      throw new NativeFilesystemError(
        5,
        "Directory entry cannot fit the response byte budget",
      );
    const cursor: DirectoryCursor | null = truncated
      ? { v: 1, path, version, after: entries[entries.length - 1]!.name }
      : null;
    const nextCursor = cursor
      ? Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
      : null;
    if (nextCursor && nextCursor.length > MAX_CURSOR_CHARS)
      throw new NativeFilesystemError(
        5,
        "Directory cursor exceeds its supported bound",
      );
    const page = { path, entries, truncated, nextCursor };
    if (Buffer.byteLength(JSON.stringify(page), "utf8") <= MAX_DIRECTORY_BYTES)
      return page;
    entries.pop();
  }
}

/** Reuse the native reader's reserved namespace for other held-root reads. */
export function isReservedNativeWorkspacePath(path: string): boolean {
  return path.split("/").some(reservedComponent);
}

function reservedComponent(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ".git" || lower.startsWith(".legioncode-edit-");
}
