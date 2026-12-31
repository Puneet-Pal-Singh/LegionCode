import { randomInt } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { join } from "node:path";

function changed(): never {
  throw new Error("Private worker directory changed");
}

function verify(stat: BigIntStats, original: BigIntStats) {
  if (!stat.isDirectory() || stat.ino <= 0n || stat.birthtimeNs <= 0n || stat.dev !== original.dev || stat.ino !== original.ino ||
      stat.birthtimeNs !== original.birthtimeNs || stat.uid !== BigInt(process.geteuid!()) ||
      (stat.mode & 0o077n) !== 0n) changed();
}

async function hold(path: string, assertParent: () => Promise<void>) {
  const handle = await open(path, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const original = await handle.stat({ bigint: true });
    async function assertCurrent() {
      await assertParent();
      verify(await handle.stat({ bigint: true }), original);
      verify(await lstat(path, { bigint: true }), original);
      if (await realpath(path) !== path) changed();
    }
    await assertCurrent();
    return {
      path, original, fd: handle.fd, assertCurrent,
      detach: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

type DirectoryJournal = Pick<Awaited<ReturnType<typeof import("./local-worker-recovery.js").startWorkerJournal>>,
  "allocating" | "allocated">;

function privateName(prefix: string) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return prefix + Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join("");
}

async function allocate(parent: string, name: string, assertParent: () => Promise<void>, journal: DirectoryJournal) {
  await assertParent();
  const path = join(parent, name);
  await journal.allocating(name);
  await assertParent();
  await mkdir(path, { mode: 0o700 });
  const pin = await hold(path, assertParent);
  try {
    await journal.allocated(pin);
    await pin.assertCurrent();
    return pin;
  } catch (error) {
    await pin.detach();
    throw error;
  }
}

export function createWorkerGitDirectory(root: string, assertParent: () => Promise<void>, journal: DirectoryJournal) {
  return allocate(root, ".git", assertParent, journal);
}

export function createWorkerScratch(parent: string, assertParent: () => Promise<void>, journal: DirectoryJournal) {
  return allocate(parent, privateName("worker-tmp-"), assertParent, journal);
}

export function createCommandScratch(container: Awaited<ReturnType<typeof hold>>, journal: DirectoryJournal) {
  return allocate(container.path, privateName("command-"), container.assertCurrent, journal);
}
