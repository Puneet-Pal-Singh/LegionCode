import { fileStorage, openPrivate, sealPrivate } from "./protected-storage";
import { z } from "zod";
import { app, dialog, type Session, type BrowserWindow } from "electron";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubUserSchema } from "@repo/shared-types";
import type { HostedAccountSnapshot } from "../shared/hosted-account";
import { prepareDesktopPrivateDirectory } from "./desktop-private-profile";
import { DESKTOP_HOSTED_TARGET } from "./hosted-target";

type Account = NonNullable<HostedAccountSnapshot["account"]>;
export const macDesktopRoot = () => join(app.getPath("appData"), "@legioncode", "desktop");
export const accountProfileKey = (id: string) =>
  createHash("sha256").update(DESKTOP_HOSTED_TARGET.target + ":" + id).digest("hex");
const root = () => realpathSync(app.getPath("userData"));
const offlinePath = () => join(root(), "offline-" + DESKTOP_HOSTED_TARGET.target + (fileStorage ? "-v2.bin" : ".bin"));

// Only a hint for the welcome screen. Never infer identity from files on disk.
export function hasSavedSession() {
  if (fileStorage) return existsSync(offlinePath());
  const partition = DESKTOP_HOSTED_TARGET.partition.slice("persist:".length);
  return existsSync(offlinePath()) ||
    existsSync(join(app.getPath("sessionData"), "Partitions", partition, "Cookies"));
}

let savedSnapshot: string | undefined;

export function forgetOfflineAccount() {
  savedSnapshot = undefined;
  rmSync(offlinePath(), { force: true });
}

export function localAccount(account: Account): Account {
  return {
    ...account, cloudAccess: false, githubScopes: [], commitIdentity: undefined,
  };
}

const purpose = "login:" + DESKTOP_HOSTED_TARGET.target;
export const SESSION_COOKIE = "legioncode_session";
const query = { url: DESKTOP_HOSTED_TARGET.brainOrigin, name: SESSION_COOKIE };
const savedLogin = z.object({
  account: GitHubUserSchema,
  value: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  expirationDate: z.number().finite().positive(),
}).strict();

function readSnapshot() {
  return JSON.parse(openPrivate(root(), purpose, readFileSync(offlinePath())));
}

// macOS keeps Chromium's network session in memory. Restore only the verified
// first-party sign-in cookie, never a browser profile or a renderer cookie jar.
export async function restoreSignIn(session: Session) {
  if (!fileStorage || !existsSync(offlinePath())) return;
  const { value, expirationDate } = savedLogin.parse(readSnapshot());
  if (expirationDate * 1000 <= Date.now()) return;
  await session.cookies.set({ ...query, value, expirationDate, path: "/", secure: true,
    httpOnly: true, sameSite: "lax" });
}

export async function rememberOfflineAccount(account: Account, session: Session, current: () => boolean) {
  const path = offlinePath();
  let snapshot = JSON.stringify(localAccount(account));
  if (fileStorage) {
    const cookies = await session.cookies.get(query);
    const cookie = cookies[0];
    if (cookies.length !== 1 || !cookie?.httpOnly || !cookie.secure || !cookie.hostOnly ||
        cookie.path !== "/" || !cookie.expirationDate || cookie.expirationDate * 1000 <= Date.now())
      throw new Error("Session unavailable");
    snapshot = JSON.stringify(savedLogin.parse({ account: localAccount(account),
      value: cookie.value, expirationDate: cookie.expirationDate }));
  }
  if (!current() || (snapshot === savedSnapshot && existsSync(path))) return;
  const encrypted = sealPrivate(root(), purpose, snapshot);
  const temporary = path + "." + crypto.randomUUID();
  writeFileSync(temporary, encrypted, { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
  savedSnapshot = snapshot;
}

export function offlineAccount() {
  if (!existsSync(offlinePath())) return undefined;
  try {
    const data = readSnapshot();
    if (!fileStorage) return GitHubUserSchema.parse(data);
    const saved = savedLogin.parse(data);
    return saved.expirationDate * 1000 > Date.now() ? localAccount(saved.account) : undefined;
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
  const key = accountProfileKey(account.id);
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
