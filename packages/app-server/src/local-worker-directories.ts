import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

function changed(): never {
  throw new Error("Private worker directory changed");
}

function verify(stat: BigIntStats, original: BigIntStats) {
  if (!stat.isDirectory() || stat.dev !== original.dev || stat.ino !== original.ino ||
      stat.birthtimeNs !== original.birthtimeNs || stat.uid !== BigInt(process.geteuid!()) ||
      (stat.mode & 0o077n) !== 0n) changed();
}

// Children can populate only these two host-created directories. Never walk
// the checkout itself, follow links, cross volumes or remove a replaced root.
async function empty(directory: string, original: BigIntStats, depth = 0): Promise<void> {
  if (depth > 64 || await realpath(directory) !== directory) changed();
  const check = async () => {
    const current = await lstat(directory, { bigint: true });
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino ||
        current.birthtimeNs !== original.birthtimeNs) changed();
  };
  await check();
  for await (const entry of await opendir(directory)) {
    const name = join(directory, entry.name);
    const stat = await lstat(name, { bigint: true });
    if (stat.dev !== original.dev || stat.uid !== original.uid) changed();
    if (stat.isDirectory()) {
      await empty(name, stat, depth + 1);
      await rmdir(name);
    } else {
      if (!stat.isFile() || stat.nlink !== 1n) changed();
      await unlink(name);
    }
  }
  await check();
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
      path, fd: handle.fd, assertCurrent,
      async dispose() {
        try {
          await assertCurrent();
          await empty(path, original);
          await assertCurrent();
          await rmdir(path);
        } finally {
          await handle.close();
        }
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function createWorkerGitDirectory(root: string, assertParent: () => Promise<void>) {
  await assertParent();
  const path = join(root, ".git");
  await mkdir(path, { mode: 0o700 });
  return hold(path, assertParent);
}

export async function withWorkerScratch<T>(parent: string, assertParent: () => Promise<void>,
    operation: (scratch: Awaited<ReturnType<typeof hold>>) => Promise<T>, failed: () => void): Promise<T> {
  await assertParent();
  const path = await mkdtemp(join(parent, "worker-tmp-"));
  const scratch = await hold(path, assertParent).catch(error => { failed(); throw error; });
  try {
    return await operation(scratch);
  } finally {
    await scratch.dispose().catch(error => { failed(); throw error; });
  }
}
