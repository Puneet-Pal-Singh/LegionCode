import { app, dialog, safeStorage, type BrowserWindow } from "electron";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubUserSchema } from "@repo/shared-types";
import type { HostedAccountSnapshot } from "../shared/hosted-account";
import { prepareDesktopPrivateDirectory } from "./desktop-private-profile";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

type Account = NonNullable<HostedAccountSnapshot["account"]>;
const root = () => realpathSync(app.getPath("userData"));
const offlinePath = () => join(root(), "offline-" + DESKTOP_HOSTED_TARGET.target + ".bin");

// Only a hint for the welcome screen. Never infer identity from files on disk.
export function hasSavedSession() {
  const partition = DESKTOP_HOSTED_TARGET.partition.slice("persist:".length);
  return existsSync(offlinePath()) ||
    existsSync(join(app.getPath("sessionData"), "Partitions", partition, "Cookies"));
}

let savedSnapshot: string | undefined;

export function forgetOfflineAccount() {
  savedSnapshot = undefined;
  rmSync(offlinePath(), { force: true });
}

function hasProtectedStorage() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
}

export function rememberOfflineAccount(account: Account) {
  const path = offlinePath();
  const snapshot = JSON.stringify({
    ...account, cloudAccess: false, githubScopes: [], commitIdentity: undefined,
  });
  if (snapshot === savedSnapshot && existsSync(path)) return;
  if (!hasProtectedStorage()) {
    forgetOfflineAccount();
    return;
  }
  const encrypted = safeStorage.encryptString(snapshot);
  const temporary = path + "." + crypto.randomUUID();
  writeFileSync(temporary, encrypted, { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  savedSnapshot = snapshot;
}

export function offlineAccount() {
  if (!existsSync(offlinePath()) || !hasProtectedStorage()) return undefined;
  try {
    const data = safeStorage.decryptString(readFileSync(offlinePath()));
    return GitHubUserSchema.parse(JSON.parse(data));
  } catch {
    console.warn("Offline profile unavailable. Sign in again to restore local access.");
    return undefined;
  }
}

export interface LocalProfile {
  owner: string;
  directory: string;
  partition?: string;
}

let active: LocalProfile | undefined;
export function profileDirectory() {
  if (!active) throw new Error("Sign in to use a local profile");
  return active.directory;
}

// Keep the legacy SQLite database, worktree grants, protected keys and Chromium
// profile in place. Every other account gets its own directory and partition.
export async function selectProfile(parent: BrowserWindow, account: Account) {
  if (active) {
    if (active.owner !== account.id) throw new Error("Restart required to switch profiles");
    return active;
  }
  const directory = root();
  const key = createHash("sha256").update(DESKTOP_HOSTED_TARGET.target + ":" + account.id).digest("hex");
  const marker = join(directory, "legacy-profile-owner");
  const files = readdirSync(directory);
  const legacy = ["local-events.sqlite", "thread-events.json", "workspace-grant.json", "provider-credentials",
    "chat-media"].filter(name => files.includes(name));
  if (!existsSync(marker) && (legacy.length || files.some(name => name.startsWith("provider-profile-")))) {
    const choice = await dialog.showMessageBox(parent, {
      type: "question", message: "Use the existing local profile with " + (account.email || account.login) + "?",
      detail: "This computer has earlier LegionCode data. Projects, history, settings and saved agent connections will stay on this device. Other accounts will use separate profiles. Files and installed CLIs can still be shared by this OS user. Choose Later to sign out and decide next time.",
      buttons: ["Use this profile", "Show in folder", "Later"], defaultId: 2, cancelId: 2,
    });
    if (choice.response === 1) {
      const { shell } = await import("electron");
      shell.showItemInFolder(join(directory, legacy[0] ?? "provider-credentials"));
    }
    if (choice.response !== 0) return undefined;
    writeFileSync(marker, key, { flag: "wx", mode: 0o600 });
  }
  if (existsSync(marker) && readFileSync(marker, "utf8") === key) {
    active = { owner: account.id, directory };
  } else {
    const profiles = join(directory, "account-profiles");
    prepareDesktopPrivateDirectory(profiles);
    const location = join(profiles, key);
    prepareDesktopPrivateDirectory(location);
    active = { owner: account.id, directory: location, partition: "persist:profile-" + key };
  }
  return active;
}
