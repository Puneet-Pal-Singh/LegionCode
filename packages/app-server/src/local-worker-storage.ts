import type { CheckoutReservation } from "./local-worker-capacity.js";
import { assertWorkerPermission } from "./local-worker-refusal.js";
import { randomInt, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename } from "node:fs/promises";
import { dirname, isAbsolute, join, sep } from "node:path";
import { createCommandScratch, createWorkerGitDirectory, createWorkerScratch } from "./local-worker-directories.js";
import { startWorkerJournal } from "./local-worker-recovery.js";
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

/** Only the host populates sources. Git metadata has separate journal receipts. */
export async function openWorkerStorage(host: Host, source: string, signal: AbortSignal,
    reservation: CheckoutReservation, shell: boolean) {
  const { storageDirectory: parent, anchor } = host;
  if (!isAbsolute(parent) || !isAbsolute(source) || source === sep || parent === source ||
      parent.startsWith(source + sep) || source.startsWith(parent + sep)) throw changed();
  async function checkParent() {
    const stat = await privateDirectory(parent);
    if (stat.dev.toString(16) !== anchor.device || stat.ino.toString(16) !== anchor.inode ||
        stat.birthtimeNs.toString(16) !== anchor.birthtimeNs) throw changed();
    return stat;
  }
  const profile = await checkParent();
  signal.throwIfAborted();
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const root = join(parent, "worker-" + Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join(""));
  async function reserveJournal(path: string) {
    await checkParent();
    signal.throwIfAborted();
    reservation.claim(host.capacity, shell);
    try {
      return await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      // Only a definite refusal of the first exclusive create has zero
      // retained usage. I/O ambiguity and all later failures stay charged.
      const failure = error as NodeJS.ErrnoException;
      if (failure.syscall === "open" && failure.path === path &&
          ["EACCES", "EPERM", "EROFS", "EDQUOT", "ENOSPC", "EEXIST", "EMLINK",
            "ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG"].includes(failure.code ?? "")) {
        await checkParent();
        reservation.detached({ bytes: 0n, entries: 0 });
      }
      throw error;
    }
  }

  const entries = new Map<string, BigIntStats>();
  async function check(path: string, directory: boolean) {
    const expected = entries.get(path);
    if (!expected || expected.isDirectory() !== directory) throw changed();
    const name = join(root, path);
    const stat = directory ? await privateDirectory(name) : await lstat(name, { bigint: true });
    if (!same(stat, expected) || (!directory && (!stat.isFile() || stat.nlink !== 1n ||
        stat.ctimeNs !== expected.ctimeNs || await realpath(name) !== name))) throw changed();
  }

  let git: Awaited<ReturnType<typeof createWorkerGitDirectory>> | undefined;

  async function checkRoot() {
    await checkParent();
    await check(".", true);
  }

  let journal: Awaited<ReturnType<typeof startWorkerJournal>>;
  type Scratch = Awaited<ReturnType<typeof createWorkerScratch>>;
  let scratch: Scratch | undefined;
  let scratchFailure = false;
  let editFailed = false;

  async function prepareRepository() {
    signal.throwIfAborted();
    if (!shell || git) throw changed();
    const directory = await createWorkerGitDirectory(root, checkRoot, journal);
    git = directory;
    return {
      directory,
      paths: [...entries].filter(([, stat]) => stat.isFile()).map(([path]) => path),
      async verify(permits: (path: string, directory: boolean, signal: AbortSignal) => Promise<boolean>,
          active: AbortSignal) {
        await checkRoot();
        for (const [path, stat] of entries) {
          active.throwIfAborted();
          if (!await permits(path, stat.isDirectory(), active)) throw changed();
          await check(path, stat.isDirectory());
          if (!stat.isDirectory()) continue;
          for (const name of await readdir(join(root, path))) {
            if (path === "." && name === ".git") continue;
            if (!entries.has(join(path, name))) throw changed();
          }
        }
      },
      withScratch: async <T>(operation: (held: Scratch, containerFd: number) => Promise<T>) => {
        if (scratchFailure) throw changed();
        await journal.beforeCommand();
        scratchFailure = true;
        scratch ??= await createWorkerScratch(parent, checkRoot, journal);
        const container = scratch;
        const child = await createCommandScratch(container, journal);
        let settled = false;
        try {
          await child.assertCurrent();
          await directory.assertCurrent();
          const admitted = await journal.busy(container, child);
          try {
            if (!admitted) throw changed();
            await child.assertCurrent();
            return await operation(child, container.fd);
          } finally {
            // The private runner awaits child close even on cancellation.
            await child.assertCurrent();
            await directory.assertCurrent();
            await journal.settled(container, child, async () => {
              await child.assertCurrent();
              await directory.assertCurrent();
            });
            settled = true;
          }
        } finally {
          await child.detach();
          scratchFailure = !settled;
        }
      },
    };
  }

  async function cleanup(captured = false) {
    let receipt: BigIntStats | undefined;
    // The checkout owner has drained operations and closed the root pin.
    // Leave the private tree and its receipts for exclusive restart recovery.
    try {
      try { await scratch?.detach(); }
      finally { await git?.detach(); }
    } finally {
      receipt = await journal?.close();
    }
    if (scratchFailure) throw changed();
    if (captured && receipt && !editFailed) {
      try { reservation.detached(await journal.retained(entries, receipt)); }
      catch { console.error("Private worker reservation retained for safety."); }
    }
  }

  async function writeNew(path: string, content: Uint8Array, active: AbortSignal) {
    const file = await open(join(root, path),
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      await file.writeFile(content, { signal: active });
    } finally {
      // Even a partial write belongs to this checkout and needs cleanup.
      try {
        const stat = await file.stat({ bigint: true });
        entries.set(path, stat);
        await journal.record(path, stat);
      } finally { await file.close(); }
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
    if (directory) await journal.record(path, entries.get(path)!);
  }

  // Only replace a captured entry. A cancelled stage has no effect on the
  // visible file. After publication we own settlement even if stop arrives.
  async function replace(path: string, content: Uint8Array, active: AbortSignal, authorize: () => Promise<void>) {
    await check(path, false);
    await check(".", true);
    active.throwIfAborted();
    assertWorkerPermission();
    const stage = ".worker-" + randomUUID();
    const name = join(root, stage);
    try {
      await writeNew(stage, content, active);
      await authorize();
      await check(stage, false);
      await check(dirname(path), true);
      await check(path, false);
      active.throwIfAborted();
      assertWorkerPermission();
      await rename(name, join(root, path));
      const installed = await lstat(join(root, path), { bigint: true });
      if (!same(entries.get(stage)!, installed)) throw changed();
      entries.set(path, installed);
      await check(path, false);
      await journal.record(path, installed);
    } catch (error) {
      // Only verified restart recovery can retire an uncertain stage. Fence
      // further operations and retain the full reservation until then.
      editFailed = true;
      throw error;
    } finally {
      entries.delete(stage);
    }
  }

  let pin: LocalWorkspaceRootPin | undefined;
  try {
    journal = await startWorkerJournal(root, profile, reserveJournal, checkRoot);
    entries.set(".", journal.checkout);
    pin = new LocalWorkspaceRootPin(root, journal.handle, signal, journal.checkout, () => signal.throwIfAborted(),
      retained => quarantined.add(retained));
    await pin.assertPathCurrent();
    await checkRoot();
    return {
      pin, create, check, cleanup, replace, prepareRepository,
      get editFailed() { return editFailed; },
      contains: (path: string, directory: boolean) => entries.get(path)?.isDirectory() === directory,
    };
  } catch (error) {
    try { await pin?.close(); }
    finally { await cleanup(); }
    throw error;
  }
}
