import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath } from "node:fs/promises";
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

export async function createWorkerGitDirectory(root: string, assertParent: () => Promise<void>) {
  await assertParent();
  const path = join(root, ".git");
  await mkdir(path, { mode: 0o700 });
  return hold(path, assertParent);
}

// As with Git, the checkout owns the pin until it explicitly detaches.
export async function createWorkerScratch(parent: string, assertParent: () => Promise<void>) {
  await assertParent();
  const path = await mkdtemp(join(parent, "worker-tmp-"));
  return hold(path, assertParent);
}

export async function createCommandScratch(container: Awaited<ReturnType<typeof createWorkerScratch>>) {
  await container.assertCurrent();
  const path = await mkdtemp(join(container.path, "command-"));
  return hold(path, container.assertCurrent);
}
