import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import { eligibleChildPath } from "./local-subagent-policy.js";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";
import { LocalWorkspaceRootPin } from "./local-workspace-root-pin.js";

type Host = NonNullable<LocalWorkspaceExecutionBinding["workerCheckout"]>;
const quarantined = new Set<LocalWorkspaceRootPin>();
const changed = () => new Error("Worker checkout storage identity changed");

async function privateDirectory(path: string) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.uid !== BigInt(process.geteuid!()) ||
      (stat.mode & 0o077n) !== 0n || await realpath(path) !== path) throw changed();
  return stat;
}

function same(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

/** Only the host populates this tree. No recursive removal, even on failed capture. */
export async function openWorkerStorage(host: Host, source: string, signal: AbortSignal) {
  const { storageDirectory: parent, anchor } = host;
  if (!isAbsolute(parent) || !isAbsolute(source) || source === sep || parent === source ||
      parent.startsWith(source + sep) || source.startsWith(parent + sep)) throw changed();
  async function checkParent() {
    const stat = await privateDirectory(parent);
    if (stat.dev.toString(16) !== anchor.device || stat.ino.toString(16) !== anchor.inode ||
        stat.birthtimeNs.toString(16) !== anchor.birthtimeNs) throw changed();
  }
  await checkParent();
  signal.throwIfAborted();
  const root = await mkdtemp(join(parent, "worker-"));
  const original = await privateDirectory(root);
  const entries = new Map<string, BigIntStats>([[".", original]]);
  async function check(path: string, directory: boolean) {
    const expected = entries.get(path);
    if (!expected || expected.isDirectory() !== directory) throw changed();
    const name = join(root, path);
    const stat = directory ? await privateDirectory(name) : await lstat(name, { bigint: true });
    if (!same(stat, expected) || (!directory && (!stat.isFile() || stat.nlink !== 1n ||
        stat.ctimeNs !== expected.ctimeNs || await realpath(name) !== name))) throw changed();
  }

  async function cleanup() {
    await checkParent();
    await check(".", true);
    // Reject substitutions before touching the first entry. Never follow a
    // replaced ancestor or delete unknown files introduced after capture.
    for (const [path, stat] of entries) await check(path, stat.isDirectory());
    for (const [path, stat] of [...entries].reverse()) {
      if (path !== ".") await check(dirname(path), true);
      await check(path, stat.isDirectory());
      if (stat.isDirectory()) await rmdir(join(root, path));
      else await unlink(join(root, path));
    }
  }

  async function writeNew(path: string, content: Uint8Array, active: AbortSignal) {
    const file = await open(join(root, path),
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      await file.writeFile(content, { signal: active });
    } finally {
      // Even a partial write belongs to this checkout and needs cleanup.
      try { entries.set(path, await file.stat({ bigint: true })); }
      finally { await file.close(); }
    }
  }

  async function create(path: string, content?: Uint8Array) {
    const directory = content === undefined;
    if (!eligibleChildPath(path, directory) || entries.has(path)) throw changed();
    await check(dirname(path), true);
    signal.throwIfAborted();
    const name = join(root, path);
    if (directory) {
      await mkdir(name, { mode: 0o700 });
      entries.set(path, await privateDirectory(name));
    } else {
      await writeNew(path, content, signal);
    }
    await check(path, directory);
  }

  // Only replace a captured entry. A cancelled stage has no effect on the
  // visible file. After publication we own settlement even if stop arrives.
  async function replace(path: string, content: Uint8Array, active: AbortSignal, authorize: () => Promise<void>) {
    await check(path, false);
    await check(".", true);
    const stage = ".worker-" + randomUUID();
    const name = join(root, stage);
    let published = false;
    try {
      await writeNew(stage, content, active);
      await authorize();
      await check(stage, false);
      await check(dirname(path), true);
      await check(path, false);
      active.throwIfAborted();
      await rename(name, join(root, path));
      published = true;
      const installed = await lstat(join(root, path), { bigint: true });
      if (!same(entries.get(stage)!, installed)) throw changed();
      entries.set(path, installed);
      entries.delete(stage);
      await check(path, false);
    } finally {
      if (!published && entries.has(stage)) {
        await check(stage, false);
        await unlink(name);
        entries.delete(stage);
      }
    }
  }

  let pin: LocalWorkspaceRootPin | undefined;
  try {
    const handle = await open(root, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    pin = new LocalWorkspaceRootPin(root, handle, signal, original, () => signal.throwIfAborted(),
      retained => quarantined.add(retained));
    await pin.assertPathCurrent();
    await checkParent();
    return { pin, create, check, cleanup, replace, contains: (path: string, directory: boolean) =>
      entries.get(path)?.isDirectory() === directory };
  } catch (error) {
    await pin?.close();
    await cleanup();
    throw error;
  }
}
