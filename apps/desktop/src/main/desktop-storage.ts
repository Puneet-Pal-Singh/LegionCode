import { app, dialog, shell, type BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { lstat, opendir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import { profileDirectory } from "./account-profile";
import { privateFolder, publishFile, storageHome, type StorageHome } from "./storage-home";
import { storeOutput } from "./storage-output";
import { StorageArea, StorageCommand, type StorageResponse } from "../shared/storage";

const preference = () => join(profileDirectory(), "managed-worktree-root.json");
async function rootPreference() {
  try {
    const path = preference();
    const info = await lstat(path);
    if (!info.isFile() || info.size > 16384) throw new Error("Invalid worktree preference");
    const root: unknown = JSON.parse(await readFile(path, "utf8"));
    if (root === null || (typeof root === "string" && isAbsolute(root))) return root;
    throw new Error("Invalid worktree preference");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function customRoot(home: StorageHome, directory: string) {
  if (await realpath(directory) !== directory || [home.root, app.getPath("userData"), app.getPath("appData")]
    .some(root => root === directory || directory.startsWith(root + sep)) ||
    directory.split(sep).includes(".codex")) throw new Error("Choose a separate worktree folder");
  return privateFolder(await privateFolder(directory, "LegionCode-worktrees"), home.account);
}

export async function managedRoot(home: StorageHome) {
  const root = await rootPreference();
  return root ? customRoot(home, root) : home.paths.worktrees;
}

async function usage(root: string) {
  const queue = [root];
  let files = 0, bytes = 0, partial = false, remaining = 30000;
  while (queue.length && remaining > 0) {
    const directory = queue.pop()!;
    try {
      if (await realpath(directory) !== directory) { partial = true; continue; }
      for await (const entry of await opendir(directory)) {
        if (entry.name === ".DS_Store") continue;
        if (--remaining <= 0) { partial = true; break; }
        const path = join(directory, entry.name);
        if (entry.isDirectory()) queue.push(path);
        else if (entry.isFile()) {
          const info = await lstat(path);
          if (info.isFile()) { bytes += info.size; files++; }
        }
      }
    } catch { partial = true; }
  }
  return { bytes, files, partial };
}

async function clearStale(home: StorageHome) {
  let removed = 0;
  for (const folder of [home.paths.tmp, home.paths.cache]) {
    for await (const entry of await opendir(folder)) {
      if (!entry.isFile() || !/^lc-[a-f0-9-]{36}\.(tmp|cache)$/.test(entry.name)) continue;
      const path = join(folder, entry.name);
      const info = await lstat(path);
      if (info.isFile() && info.mtimeMs < Date.now() - 86400000 && await realpath(folder) === folder) {
        await unlink(path);
        removed++;
      }
    }
  }
  return removed;
}

export async function desktopStorage(owner: string, window: BrowserWindow, value: unknown, check: () => void): Promise<StorageResponse> {
  const command = StorageCommand.parse(value);
  const home = await storageHome(owner);
  check();
  if (command.action === "save") {
    const path = await storeOutput(home, command).catch(async error => {
      // A single daily diagnostic. No file paths, identifiers or prompt content.
      const day = new Date().toISOString().slice(0, 10);
      await publishFile(home.paths.logs, day + "-save.log", Buffer.from("Output save failed. Check permissions and free space.\n"), home.paths.tmp)
        .catch(() => console.warn("Storage diagnostic unavailable"));
      throw error;
    });
    check();
    if (command.reveal) shell.showItemInFolder(path);
    return { path };
  }
  if (command.action === "choose" || command.action === "reset") {
    let choice: string | null = null;
    if (command.action === "choose") {
      const result = await dialog.showOpenDialog(window, {
        title: "Choose a parent for new worktrees", properties: ["openDirectory", "createDirectory"],
      });
      check();
      if (result.canceled || !result.filePaths[0]) return { path: home.root };
      choice = await realpath(result.filePaths[0]);
      await customRoot(home, choice);
    }
    const temporary = preference() + "." + randomUUID();
    check();
    await writeFile(temporary, JSON.stringify(choice), { mode: 0o600, flag: "wx" });
    await rename(temporary, preference());
    return { path: home.root };
  }
  if (command.action === "clear") {
    const answer = await dialog.showMessageBox(window, { message: "Clear temporary files older than a day?",
      detail: "Only LegionCode scratch and cache files for this account will be removed.",
      buttons: ["Cancel", "Clear files"], defaultId: 0, cancelId: 0 });
    check();
    return { path: home.root, removed: answer.response === 1 ? await clearStale(home) : undefined };
  }
  const areas = { ...home.paths, skills: join(home.root, "skills"), commands: join(home.root, "commands") };
  let offline = false;
  try { areas.worktrees = await managedRoot(home); } catch { offline = true; }
  if (command.action === "reveal") {
    if (command.area === "worktrees" && offline) throw new Error("Worktree folder unavailable");
    const path = command.area ? areas[command.area] : home.root;
    check();
    if (await shell.openPath(path)) throw new Error("Could not open folder");
    return { path };
  }
  const rows = await Promise.all(StorageArea.options.map(async area => {
    if (area === "worktrees" && offline) return { area, path: "", bytes: 0, files: 0, partial: true };
    const path = areas[area];
    return { area, path, ...await usage(path) };
  }));
  const historyBytes = (await lstat(join(profileDirectory(), "local-events.sqlite")).catch(() => null))?.size;
  check();
  return { path: home.root, rows, historyBytes, custom: offline || areas.worktrees !== home.paths.worktrees };
}
