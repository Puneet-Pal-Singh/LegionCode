import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, type BigIntStats } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { codexRuntime } from "@repo/harness-codex/runtime";
import type { DesktopCodexRuntimePreparation } from "../shared/desktop-api";

const runFile = promisify(execFile);
const archiveByteLimit = 256 * 1024 * 1024;
const pin = codexRuntime.platforms["darwin-arm64"];
export const bundledCodexPath = "@openai/codex/" + pin.relativeExecutablePath;
const executableMembers = ["bin/codex", "bin/codex-code-mode-host", "codex-path/rg"] as const;
const requiredMembers = [...executableMembers, "codex-package.json"];
const packageMembers = [
  "package/package.json",
  "package/README.md",
] as const;

/** Only Main resolves the prepared slot. The privileged installer repins its own copy. */
export async function resolvePreparedCodexExecutable(userData: string): Promise<string | undefined> {
  if (process.platform !== "darwin" || process.arch !== "arm64") return undefined;
  const root = join(await realpath(userData), "codex-runtimes", `${codexRuntime.version}-darwin-arm64`);
  try {
    await lstat(root);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  await verifyRuntime(root, AbortSignal.timeout(30_000));
  return join(root, "bin", "codex");
}

// Download and unpack only the approved release into this app's runtime
// directory. Protected execution and account custody remain separate.
export async function prepareLocalCodexRuntime(
  userData: string,
  signal: AbortSignal,
): Promise<DesktopCodexRuntimePreparation> {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    return { state: "unsupported" };

  const architecturePath = pin.relativeExecutablePath.split("/").slice(0, 2).join("/");
  const archiveRoot = `package/${architecturePath}`;
  let staging: string | undefined;
  try {
    const directory = join(await realpath(userData), "codex-runtimes");
    await mkdir(directory, { mode: 0o700, recursive: true });
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0)
      return { state: "unavailable" };
    const destination = join(directory, `${codexRuntime.version}-darwin-arm64`);
    const existing = await lstat(destination).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (!existing.isDirectory() || (existing.mode & 0o077) !== 0)
        return { state: "unavailable" };
      await verifyRuntime(destination, signal);
      return { state: "already_present", version: codexRuntime.version };
    }

    staging = await mkdtemp(join(directory, ".prepare-"));
    const archive = join(staging, "runtime.tgz");
    await downloadArchive(pin.npmTarball, archive, pin.archiveSha256, pin.npmIntegrity, signal);
    const options: ExecFileOptionsWithStringEncoding = {
      cwd: staging,
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      timeout: 30_000,
      killSignal: "SIGKILL",
      encoding: "utf8",
      maxBuffer: 32_768,
      signal,
    };
    const { stdout } = await runTar(["-tf", archive], options);
    const entries = archiveEntries(stdout, archiveRoot);
    await runTar([
      "--no-same-owner", "--no-same-permissions", "-xf", archive,
    ], options);

    const runtime = join(staging, archiveRoot);
    await requireDirectory(join(staging, "package"));
    await requireDirectory(join(staging, "package", "vendor"));
    await requireDirectory(runtime);
    await validatePackage(runtime, entries);
    await verifyRuntime(runtime, signal);
    signal.throwIfAborted();
    await chmod(runtime, 0o700);
    signal.throwIfAborted();
    // The app holds Electron's single-instance lock. This is the sole publisher
    // for the slot. A populated destination is never replaced by rename.
    await rename(runtime, destination);
    return { state: "prepared", version: codexRuntime.version };
  } catch {
    return { state: "unavailable" };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function runTar(args: string[], options: ExecFileOptionsWithStringEncoding) {
  const completion = runFile("/usr/bin/tar", args, options);
  const closed = new Promise<void>((resolve) => {
    completion.child.once("close", () => resolve());
  });
  try {
    return await completion;
  } finally {
    // execFile can reject for an abort while tar still owns the staging tree.
    await closed;
  }
}

async function downloadArchive(
  url: string, destination: string, sha256: string, integrity: string, signal: AbortSignal,
): Promise<void> {
  const response = await fetch(url, { credentials: "omit", redirect: "error", signal });
  if (response.status !== 200 || !response.body) throw new Error("Codex archive unavailable");
  const hash = createHash("sha256");
  const sri = createHash("sha512");
  let received = 0;
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > archiveByteLimit) {
        callback(new Error("Codex archive exceeds its byte limit"));
        return;
      }
      hash.update(chunk);
      sri.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.from(readArchive(response.body)),
    verify,
    createWriteStream(destination, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  if (hash.digest("hex") !== sha256 || `sha512-${sri.digest("base64")}` !== integrity)
    throw new Error("Codex archive integrity mismatch");
}

async function* readArchive(body: NonNullable<Response["body"]>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function archiveEntries(listing: string, root: string): Set<string> {
  const entries = new Set<string>();
  const names = listing.trimEnd().split("\n");
  if (names.length > 128) throw new Error("Codex archive has too many members");
  for (const name of names) {
    const path = name.replace(/\/$/u, "");
    if (path === "package" || path === "package/vendor" || path === root ||
        packageMembers.some((member) => member === path)) continue;
    if (!path.startsWith(`${root}/`) || !/^[\w./-]+$/u.test(path) ||
        path.split("/").some((component) => !component || component === "." || component === ".."))
      throw new Error("Unexpected Codex archive member");
    if (!name.endsWith("/")) {
      const relative = path.slice(root.length + 1);
      if (entries.has(relative)) throw new Error("Duplicate Codex archive member");
      entries.add(relative);
    }
  }
  for (const required of requiredMembers) {
    if (!entries.has(required)) throw new Error("Codex archive is incomplete");
  }
  return entries;
}

async function validatePackage(root: string, expected: Set<string>, prefix = ""): Promise<void> {
  for (const name of await readdir(join(root, prefix))) {
    const relative = prefix ? `${prefix}/${name}` : name;
    const metadata = await lstat(join(root, relative));
    if (metadata.uid !== process.getuid?.() || (metadata.mode & 0o7022) !== 0)
      throw new Error("Unexpected Codex package ownership or permissions");
    if (metadata.isDirectory()) {
      await validatePackage(root, expected, relative);
    } else if (!metadata.isFile() || metadata.nlink !== 1 || !expected.delete(relative)) {
      throw new Error("Unexpected Codex package file");
    }
  }
  if (!prefix && expected.size) throw new Error("Codex extraction was incomplete");
}

async function requireDirectory(path: string): Promise<void> {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o7022) !== 0)
    throw new Error("Unexpected Codex package directory");
}

async function verifyRuntime(root: string, signal: AbortSignal): Promise<void> {
  await requireDirectory(root);
  await requireDirectory(join(root, "bin"));
  await requireDirectory(join(root, "codex-path"));
  for (const member of requiredMembers) {
    const metadata = await lstat(join(root, member));
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.uid !== process.getuid?.() ||
        (metadata.mode & 0o7022) !== 0 || (member !== "codex-package.json" && (metadata.mode & 0o100) === 0)) {
      throw new Error("Unexpected Codex runtime member");
    }
  }
  const binary = join(root, "bin", "codex");
  await verifyExecutable(binary, signal);
}

async function verifyExecutable(path: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (await realpath(path) !== path) throw new Error("Codex executable path changed");
  const uid = process.getuid?.();
  const identity = await lstat(path, { bigint: true });
  if (uid === undefined || !identity.isFile() || identity.nlink !== 1n || identity.uid !== BigInt(uid) ||
      (identity.mode & 0o7022n) !== 0n || (identity.mode & 0o100n) === 0n ||
      identity.size !== BigInt(pin.binarySize))
    throw new Error("Unexpected Codex executable identity");

  const descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameExecutable(identity, await descriptor.stat({ bigint: true })))
      throw new Error("Codex executable changed before verification");
    const hash = createHash("sha256");
    const bytes = descriptor.createReadStream({ autoClose: false, start: 0, end: pin.binarySize - 1, signal });
    for await (const chunk of bytes) hash.update(chunk);
    signal.throwIfAborted();
    if (hash.digest("hex") !== pin.binarySha256 ||
        !sameExecutable(identity, await descriptor.stat({ bigint: true })) ||
        await realpath(path) !== path ||
        !sameExecutable(identity, await lstat(path, { bigint: true })))
      throw new Error("Codex executable integrity mismatch");
  } finally {
    await descriptor.close();
  }
}

function sameExecutable(expected: BigIntStats, observed: BigIntStats): boolean {
  return observed.isFile() && expected.dev === observed.dev && expected.ino === observed.ino &&
    expected.uid === observed.uid && expected.gid === observed.gid && expected.nlink === observed.nlink &&
    expected.mode === observed.mode && expected.size === observed.size &&
    expected.mtimeNs === observed.mtimeNs && expected.ctimeNs === observed.ctimeNs;
}
