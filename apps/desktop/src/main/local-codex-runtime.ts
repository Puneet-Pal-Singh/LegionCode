import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { codexRuntime } from "@repo/harness-codex/runtime";
import type { DesktopCodexRuntimePreparation } from "../shared/desktop-api";

const runFile = promisify(execFile);
const archiveByteLimit = 256 * 1024 * 1024;
const pin = codexRuntime.platforms["darwin-arm64"];
const runtimeSlot = `${codexRuntime.version}-darwin-arm64`;
const executableMembers = ["bin/codex", "bin/codex-code-mode-host", "codex-path/rg"] as const;
const requiredMembers = [...executableMembers, "codex-package.json"];
const packageMembers = [
  "package/package.json",
  "package/README.md",
] as const;

// Download and unpack only the approved release into this app's runtime
// directory. Protected execution and account custody remain separate.
export async function prepareLocalCodexRuntime(
  userData: string,
  signal: AbortSignal,
): Promise<DesktopCodexRuntimePreparation> {
  if (!supportsLocalCodexRuntime())
    return { state: "unsupported" };

  const architecturePath = pin.relativeExecutablePath.split("/").slice(0, 2).join("/");
  const archiveRoot = `package/${architecturePath}`;
  let staging: string | undefined;
  try {
    const directory = await runtimeDirectory(userData);
    await mkdir(directory, { mode: 0o700, recursive: true });
    if (await findPreparedRuntime(directory, signal)) {
      return { state: "already_present", version: codexRuntime.version };
    }
    const destination = join(directory, runtimeSlot);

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

export function supportsLocalCodexRuntime(): boolean {
  return process.platform === "darwin" && process.arch === "arm64";
}

/** The same published slot and integrity check used by preparation. */
export async function findPreparedLocalCodexExecutable(
  userData: string,
  signal: AbortSignal,
): Promise<string | null> {
  return findPreparedRuntime(await runtimeDirectory(userData), signal);
}

async function runtimeDirectory(userData: string): Promise<string> {
  return join(await realpath(userData), "codex-runtimes");
}

async function findPreparedRuntime(directory: string, signal: AbortSignal): Promise<string | null> {
  const root = join(directory, runtimeSlot);
  try {
    await requirePrivateDirectory(directory);
    await requirePrivateDirectory(root);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  return verifyRuntime(root, signal);
}

async function requirePrivateDirectory(path: string): Promise<void> {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o7077) !== 0)
    throw new Error("Unexpected private Codex runtime directory");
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

async function verifyRuntime(root: string, signal: AbortSignal): Promise<string> {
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
  if ((await lstat(binary)).size !== pin.binarySize || (await digest(binary, signal)) !== pin.binarySha256) {
    throw new Error("Codex executable integrity mismatch");
  }
  signal.throwIfAborted();
  return binary;
}

async function digest(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}
