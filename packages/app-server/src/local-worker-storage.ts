import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, readdir, realpath, rename } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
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

// The profile writer is exclusive, but different turns can open workers
// concurrently. Serialize the bounded census through root creation. Charge
// a full slot for each root (including its source, Git history and journal)
// and conservatively charge unpaired artifacts and scratch separately.
// Reserve both profile entries up front, even when shell setup is delayed.
const profileSlots = 12;
const slotsPerCheckout = 2;
const reservations = new Map<string, Set<string>>();
let admission = Promise.resolve();

async function allocateCheckout(parent: string, checkParent: () => Promise<BigIntStats>, signal: AbortSignal) {
  const previous = admission;
  let release!: () => void;
  admission = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    signal.throwIfAborted();
    const profile = await checkParent();
    const key = [profile.dev, profile.ino, profile.birthtimeNs].join(":");
    const issued = reservations.get(key) ?? new Set<string>();
    // Journal creation or restart recovery may change the directory while
    // scanning. Retry only within the same total enumeration budget.
    let scanned = 0;
    for (let attempt = 0; ; attempt++) {
      const before = await checkParent();
      const charged = new Set(issued);
      for await (const { name } of await opendir(parent)) {
        signal.throwIfAborted();
        if (++scanned > 8192) throw changed();
        if (/^worker-sessions-v2-[a-f0-9]{64}$/u.test(name)) continue;
        if (!name.startsWith("worker-") && !name.startsWith(".worker-retire-")) continue;
        // Count even malformed names, symlinks and incomplete allocations.
        // Never open an entry or rely on its journal to prove it is idle.
        const journal = /^(worker-[A-Za-z0-9]{6})\.checkout-v1$/u.exec(name);
        charged.add(journal?.[1] ?? name);
      }
      if (charged.size + slotsPerCheckout > profileSlots)
        throw new Error("Private worker storage allowance exhausted");
      if ((await checkParent()).ctimeNs === before.ctimeNs) break;
      if (attempt === 2) throw changed();
    }
    signal.throwIfAborted();
    const root = await mkdtemp(join(parent, "worker-"));
    // Detachment, failed initialization and quarantine never refund a slot.
    const name = basename(root);
    if (issued.has(name)) throw changed();
    issued.add(name);
    // A slash cannot collide with a single profile entry.
    const pendingScratch = name + "/scratch";
    issued.add(pendingScratch);
    reservations.set(key, issued);
    return {
      root,
      bindScratch(path: string) {
        issued.add(basename(path));
        issued.delete(pendingScratch);
      },
    };
  } finally { release(); }
}

/** Only the host populates sources. Git metadata has separate journal receipts. */
export async function openWorkerStorage(host: Host, source: string, signal: AbortSignal) {
  const { storageDirectory: parent, anchor } = host;
  if (!isAbsolute(parent) || !isAbsolute(source) || source === sep || parent === source ||
      parent.startsWith(source + sep) || source.startsWith(parent + sep)) throw changed();
  async function checkParent() {
    const stat = await privateDirectory(parent);
    if (stat.dev.toString(16) !== anchor.device || stat.ino.toString(16) !== anchor.inode ||
        stat.birthtimeNs.toString(16) !== anchor.birthtimeNs) throw changed();
    return stat;
  }
  const { root, bindScratch } = await allocateCheckout(parent, checkParent, signal);
  const profile = await checkParent();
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

  let git: Awaited<ReturnType<typeof createWorkerGitDirectory>> | undefined;

  async function checkRoot() {
    await checkParent();
    await check(".", true);
  }

  let journal: Awaited<ReturnType<typeof startWorkerJournal>>;
  type Scratch = Awaited<ReturnType<typeof createWorkerScratch>>;
  let scratch: Scratch | undefined;
  let scratchFailure = false;

  async function prepareRepository() {
    signal.throwIfAborted();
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
        if (!scratch) {
          scratch = await createWorkerScratch(parent, checkRoot, journal);
          bindScratch(scratch.path);
        }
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

  async function cleanup() {
    // The checkout owner has drained operations and closed the root pin.
    // Leave the private tree and its receipts for exclusive restart recovery.
    try {
      try { await scratch?.detach(); }
      finally { await git?.detach(); }
    } finally {
      await journal?.close();
    }
    if (scratchFailure) throw changed();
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
    const stage = ".worker-" + randomUUID();
    const name = join(root, stage);
    try {
      await writeNew(stage, content, active);
      await authorize();
      await check(stage, false);
      await check(dirname(path), true);
      await check(path, false);
      active.throwIfAborted();
      await rename(name, join(root, path));
      const installed = await lstat(join(root, path), { bigint: true });
      if (!same(entries.get(stage)!, installed)) throw changed();
      entries.set(path, installed);
      await check(path, false);
      await journal.record(path, installed);
    } finally {
      // A cancelled stage stays private and unlisted in the source manifest.
      // Repository verification rejects extra entries before command dispatch.
      entries.delete(stage);
    }
  }

  let pin: LocalWorkspaceRootPin | undefined;
  try {
    journal = await startWorkerJournal(root, profile, original, checkRoot);
    const handle = await open(root, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    pin = new LocalWorkspaceRootPin(root, handle, signal, original, () => signal.throwIfAborted(),
      retained => quarantined.add(retained));
    await pin.assertPathCurrent();
    await checkParent();
    return { pin, create, check, cleanup, replace, prepareRepository, contains: (path: string, directory: boolean) =>
      entries.get(path)?.isDirectory() === directory };
  } catch (error) {
    await pin?.close();
    await cleanup();
    throw error;
  }
}
