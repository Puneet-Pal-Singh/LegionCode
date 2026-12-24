import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { app } from "electron";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

export const buckets = [
  "artifacts", "visualizations", "attachments", "worktrees", "exports", "sessions",
  "archived_sessions", "turn-diff-snapshots", "logs", "tmp", "cache",
] as const;
export type Bucket = typeof buckets[number];
export type StorageHome = { root: string; account: string; paths: Record<Bucket, string> };
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export async function privateFolder(parent: string, name: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name) || await realpath(parent) !== parent) throw new Error("Invalid storage parent");
  const path = join(parent, name);
  await ensurePrivate(path);
  return path;
}

async function ensurePrivate(path: string) {
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(path);
  if (!info.isDirectory() || await realpath(path) !== path ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
    throw new Error("Storage must be a private directory owned by this user");
  }
}

// Never adopt a profile, a project, or another program's home as a storage root.
export async function storageHome(owner: string): Promise<StorageHome> {
  const configured = process.env.LEGIONCODE_HOME;
  const personal = await realpath(homedir());
  if (configured !== undefined && !isAbsolute(configured)) throw new Error("LEGIONCODE_HOME must be absolute");
  const root = configured ? resolve(configured) : join(personal, ".legioncode");
  const parent = await realpath(dirname(root));
  if (parent !== dirname(root) || root === personal || root === parent || basename(root) === ".codex") {
    throw new Error("Invalid storage home");
  }
  if (root.split("/").includes(".codex") || root.startsWith(app.getPath("userData") + "/") ||
      root === app.getPath("userData")) throw new Error("Protected storage root");
  await ensurePrivate(root);
  if (configured) {
    const existing = await readdir(root);
    if (existing.length && !existing.includes("legioncode-home-v1") && root !== join(personal, ".legioncode"))
      throw new Error("Choose an empty directory for LEGIONCODE_HOME");
    await publishFile(root, "legioncode-home-v1", Buffer.from("LegionCode\n"));
  }
  const account = digest(DESKTOP_HOSTED_TARGET.target + ":" + owner);
  const paths = {} as Record<Bucket, string>;
  for (const key of buckets) paths[key] = await privateFolder(await privateFolder(root, key), account);
  for (const key of ["skills", "commands"]) await privateFolder(root, key);
  return { root, account, paths };
}

// Publish complete content only. Never follow or replace an existing file.
export async function publishFile(directory: string, name: string, bytes: Buffer, scratch = directory) {
  if (!/^[a-z0-9_-][a-z0-9_.-]{0,179}$/i.test(name)) throw new Error("Invalid storage filename");
  await ensurePrivate(directory);
  const target = join(directory, name);
  if (scratch !== directory) await ensurePrivate(scratch);
  const pending = join(scratch, "lc-" + randomUUID() + ".tmp");
  const handle = await open(pending, "wx", 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if (await realpath(directory) !== directory) throw new Error("Storage folder changed");
    try { await link(pending, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await lstat(target);
      if (!info.isFile() || info.size !== bytes.length) throw new Error("Stored file changed");
      const current = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (!(await current.readFile()).equals(bytes)) throw new Error("Stored file changed");
      } finally { await current.close(); }
    }
    return target;
  } finally { await unlink(pending); }
}
